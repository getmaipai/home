import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import {
  registerSidecar,
  getSidecar,
  listSidecars,
  startSidecar,
  stopSidecar,
  spawnAndWaitHealthy,
  freePort,
  sweepOrphanProcesses,
  watchEngine,
  probeAlive,
  cancelEngineRespawn,
  engineRespawnState,
  engineHealthKind,
  __failEngineForTests,
  registerGracefulExit,
  __homeExitForTests,
  type SidecarDown,
  __resetSidecarsForTests,
  __blockPortForTests,
  __setSidecarTimingForTestsOnly,
  blockedPortReason,
  ForeignPortHolderError,
  __recordOwnedPortForTests,
  __resetPortOwnershipForTests,
  __setFreePortProcessScanForTests,
  __setFreePortProcessFactsForTests,
  __setFreePortKillForTests,
  stopBlockedPortHolder,
  killWithIdentityCheck,
} from "@/lib/sidecars";
import { listIssues, fixIssue, __resetFixHandlersForTests } from "@/lib/issues";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { restoreDefaultScriptedStack } from "./stackFixture";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { join } from "node:path";
import { getChatClient, __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { logsDir } from "@/lib/paths";
import { reserveFreePort } from "./fixtures/reserveFreePort";

beforeEach(() => {
  resetDb();
  __resetFixHandlersForTests();
  __resetSidecarsForTests();
  restoreDefaultScriptedStack();
});

afterEach(() => {
  __resetSidecarsForTests();
});

describe("__resetSidecarsForTests", () => {
  test("clears blocked ports and failed engine state", () => {
    const port = 39171;
    __blockPortForTests(port, process.pid);
    __failEngineForTests("chat");

    __resetSidecarsForTests();

    expect(blockedPortReason(port)).toBeUndefined();
    expect(engineHealthKind("chat", "none", port)).not.toBe("failed");
  });
});

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("waitUntil() timed out");
}

describe("registerSidecar/getSidecar/listSidecars", () => {
  test("a registered sidecar starts stopped with no base URL until given a port", () => {
    registerSidecar({ id: "no-port", command: ["true"] });
    expect(getSidecar("no-port")).toEqual({ status: "stopped", baseUrl: null });
  });

  test("a labelled sidecar uses its display label in crash Repairs", async () => {
    registerSidecar({ id: "pippa-brain", label: "Robot brain for Pippa", command: ["/no/such/bot-app"] });
    await startSidecar("pippa-brain");
    const issue = listIssues().find((i) => i.source === "sidecar:pippa-brain");
    expect(issue?.title).toBe("Robot brain for Pippa stopped");
    expect(issue?.fix?.label).toBe("Restart");
  });

  test("baseUrl is derived from the declared port", () => {
    registerSidecar({ id: "with-port", command: ["true"], port: 9999 });
    expect(getSidecar("with-port")!.baseUrl).toBe("http://127.0.0.1:9999");
  });

  test("an unregistered id returns undefined, not a default row", () => {
    expect(getSidecar("nope")).toBeUndefined();
  });

  test("listSidecars orders by startupOrder ascending", () => {
    registerSidecar({ id: "third", command: ["true"], startupOrder: 3 });
    registerSidecar({ id: "first", command: ["true"], startupOrder: 1 });
    registerSidecar({ id: "second", command: ["true"], startupOrder: 2 });
    expect(listSidecars().map((s) => s.id)).toEqual(["first", "second", "third"]);
  });
});

describe("spawnAndWaitHealthy", () => {
  test("returns the process once healthCheck passes", async () => {
    const port = reserveFreePort();
    const proc = await spawnAndWaitHealthy({
      command: ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthCheck: () => fetch(`http://127.0.0.1:${port}`).then(() => true, () => false),
      label: "test server",
    });
    try {
      expect(proc.exitCode).toBeNull();
    } finally {
      proc.kill();
    }
  });

  test("fails fast when the process exits before ever becoming healthy, rather than waiting out the full timeout", async () => {
    const started = Date.now();
    await expect(
      spawnAndWaitHealthy({
        command: ["bun", "-e", "process.exit(1)"],
        healthCheck: async () => false,
        timeoutMs: 30_000,
        label: "doomed process",
      }),
    ).rejects.toThrow(/exited early/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  // LAT-00: the engine's own stdout, "neither shows in the logs today" -
  // a rotating file beside hub.log (reusing hub.log's own createLogger,
  // never a second rotation implementation), while still visible in the
  // terminal (unchanged debug visibility under `bun run dev`).
  test("logName pipes stdout/stderr into a rotating <logName>.log, still visible on the real terminal", async () => {
    const port = reserveFreePort();
    const proc = await spawnAndWaitHealthy({
      command: ["bun", "-e", `console.log("hello from the engine"); console.error("a warning"); Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthCheck: () => fetch(`http://127.0.0.1:${port}`).then(() => true, () => false),
      label: "logged test server",
      logName: "test-engine",
    });
    try {
      expect(proc.exitCode).toBeNull();
      // The write is async (a piped stream, read line by line) - polled
      // rather than a fixed sleep, the same reasoning every other
      // eventually-consistent check in this suite already uses.
      const logPath = join(logsDir, "test-engine.log");
      let content = "";
      for (let i = 0; i < 30; i++) {
        content = await Bun.file(logPath).text().catch(() => "");
        if (content.includes("hello from the engine")) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(content).toContain("hello from the engine");
      expect(content).toContain("a warning");
    } finally {
      proc.kill();
    }
  });
});

describe("a stop that lands during a health check", () => {
  test("stays stopped when the check then answers healthy", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 20 });
    const port = reserveFreePort();
    let releaseCheck: (healthy: boolean) => void = () => {};
    let checks = 0;
    let hold = false;
    registerSidecar({
      id: "slow-check",
      command: ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthCheck: () => {
        // Until the sidecar is up the check is real; afterwards each check waits until the test lets it answer.
        if (!hold) return fetch(`http://127.0.0.1:${port}`).then(() => true, () => false);
        checks++;
        return new Promise<boolean>((resolve) => { releaseCheck = resolve; });
      },
    });
    await startSidecar("slow-check");
    hold = true;
    const deadline = Date.now() + 5_000;
    while (checks < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(checks).toBeGreaterThanOrEqual(1);
    await stopSidecar("slow-check");
    releaseCheck(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(getSidecar("slow-check")!.status).toBe("stopped");
  });
});

describe("startSidecar/stopSidecar", () => {
  test("reaches running with a real health check, then stops and frees its port", async () => {
    const port = reserveFreePort();
    registerSidecar({
      id: "health-server",
      command: ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    await startSidecar("health-server");
    expect(getSidecar("health-server")).toEqual({ status: "running", baseUrl: `http://127.0.0.1:${port}` });

    await stopSidecar("health-server");
    expect(getSidecar("health-server")!.status).toBe("stopped");

    // The port must actually free up - a fresh listener can bind it.
    // proc.kill() only sends the signal; the kernel's own socket teardown
    // isn't guaranteed synchronous with it, so this retries the bind
    // briefly rather than asserting on the very next tick.
    function tryBind(): ReturnType<typeof Bun.serve> | null {
      try {
        return Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("new") });
      } catch {
        return null;
      }
    }
    let server = tryBind();
    const deadline = Date.now() + 5_000;
    while (!server && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      server = tryBind();
    }
    expect(server).not.toBeNull();
    try {
      const res = await fetch(`http://127.0.0.1:${port}`);
      expect(await res.text()).toBe("new");
    } finally {
      server?.stop(true);
    }
  });

  test("a sidecar with no health URL is considered running once its process is up", async () => {
    registerSidecar({ id: "no-health-url", command: ["bun", "-e", "setTimeout(() => {}, 60000)"] });
    await startSidecar("no-health-url");
    expect(getSidecar("no-health-url")!.status).toBe("running");
    await stopSidecar("no-health-url");
  });

  test("a command that can never spawn ends crashed and raises a real Repairs issue with a working fix", async () => {
    registerSidecar({ id: "bad-command", command: ["definitely-not-a-real-binary-xyz"] });
    await startSidecar("bad-command");
    expect(getSidecar("bad-command")!.status).toBe("crashed");

    const issues = listIssues();
    expect(issues).toHaveLength(1);
    expect(issues[0]!.source).toBe("sidecar:bad-command");
    expect(issues[0]!.severity).toBe("error");
    expect(issues[0]!.fix).toEqual({ label: "Restart bad-command", action: "restart_sidecar:bad-command" });

    // The fix handler is real: running it (still against the same broken
    // command) fails - fixIssue()'s own contract (tests/issues.test.ts)
    // is that a throwing handler rejects rather than resolving to
    // { ok: false }, leaving the issue open rather than marking a
    // still-broken sidecar fixed.
    await expect(fixIssue(issues[0]!.id)).rejects.toThrow(/did not come back up/);
    expect(listIssues()).toHaveLength(1);
  });

  test("fixIssue's restart action genuinely brings a since-repaired sidecar back and resolves the issue", async () => {
    const port = reserveFreePort();
    // Registered with a command that fails the first time (a script
    // whose behavior depends on an env var this test flips), proving the
    // fix handler doesn't just report success unconditionally.
    registerSidecar({ id: "flaky", command: ["bun", "-e", "process.exit(1)"] });
    await startSidecar("flaky");
    const issue = listIssues()[0]!;
    expect(issue.source).toBe("sidecar:flaky");

    // "Repair" it by re-registering with a command that actually works,
    // the same way a real fix action would swap in a working config.
    registerSidecar({
      id: "flaky",
      command: ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    const result = await fixIssue(issue.id);
    expect(result.ok).toBe(true);
    expect(getSidecar("flaky")!.status).toBe("running");
    expect(listIssues()).toHaveLength(0);
    await stopSidecar("flaky");
  });

  // A code review (2026-09-06) found startSidecar() never re-checked
  // `stopping` after its await: a stopSidecar() call landing while the
  // spawn was still in flight found entry.proc still null (its own
  // kill() was a no-op) and left status "stopped", but the start then
  // resolved anyway and unconditionally overwrote that back to "running"
  // - resurrecting a sidecar someone had just explicitly stopped, with
  // no health loop watching it (startHealthLoop() would see `stopping`
  // already true and refuse to poll).
  test("a stopSidecar() call that races a still-starting spawn wins - the sidecar stays stopped and its process is killed", async () => {
    const port = reserveFreePort();
    registerSidecar({
      id: "racy",
      // Deliberately slow to become healthy, so there's a real window to
      // race a stop into: this only starts listening after a delay, not
      // instantly, matching how a real sidecar (a search index warming
      // up, a model loading) can take real time between spawn and health.
      command: ["bun", "-e", `setTimeout(() => Bun.serve({ port: ${port}, fetch: () => new Response("ok") }), 700);`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });

    const startPromise = startSidecar("racy");
    await new Promise((r) => setTimeout(r, 50)); // let the spawn actually begin
    expect(getSidecar("racy")!.status).toBe("starting");

    await stopSidecar("racy");
    expect(getSidecar("racy")!.status).toBe("stopped");

    await startPromise; // the original start resolves once the delayed server comes up

    // The race must not have flipped this back to "running".
    expect(getSidecar("racy")!.status).toBe("stopped");

    // And the process the delayed spawn eventually produced must
    // actually have been killed, not merely un-tracked.
    await waitUntil(async () => {
      const up = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(300) }).then(() => true, () => false);
      return !up;
    }, 5_000);
  }, 10_000);
});

describe("the health-poll loop", () => {
  test("detects a crash, raises an issue, and auto-restarts with backoff", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [50] });
    const port = reserveFreePort();
    // A marker file makes it crash exactly once, on its first boot -
    // without it, the identical command would also self-destruct on the
    // auto-restart's respawn (and every respawn after that), making
    // "comes back and stays up" nondeterministic to observe from outside.
    const markerPath = `${require("node:os").tmpdir()}/maipai-sidecar-test-crash-once-${port}`;
    require("node:fs").rmSync(markerPath, { force: true });
    registerSidecar({
      id: "crashes-soon",
      command: [
        "bun",
        "-e",
        `const fs = require("node:fs"); const p = ${JSON.stringify(markerPath)}; Bun.serve({ port: ${port}, fetch: () => new Response("ok") }); if (!fs.existsSync(p)) { fs.writeFileSync(p, "1"); setTimeout(() => process.exit(1), 300); }`,
      ],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    try {
      await startSidecar("crashes-soon");
      expect(getSidecar("crashes-soon")!.status).toBe("running");

      await waitUntil(() => listIssues().some((i) => i.source === "sidecar:crashes-soon"), 5_000);
      const issue = listIssues().find((i) => i.source === "sidecar:crashes-soon")!;
      expect(issue.severity).toBe("error");

      // The marker is already written, so the auto-restart's respawn
      // stays up this time - the health loop's own retry, not a person
      // clicking Fix, should bring it back and resolve the issue on its
      // own.
      await waitUntil(() => getSidecar("crashes-soon")!.status === "running", 5_000);
      await waitUntil(() => listIssues().length === 0, 5_000);
    } finally {
      await stopSidecar("crashes-soon");
      require("node:fs").rmSync(markerPath, { force: true });
    }
  }, 15_000);
});

describe("a sidecar that passes its health check and then exits, every time", () => {
  // 2026-12-24: a robot program that stopped right after its port opened was started 86 times in 30 minutes, 12.6 s apart,
  // because every healthy start reset the backoff to its first step.
  test("backs off between restarts instead of restarting at the first step forever", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 50, backoffMs: [20, 5_000] });
    const port = reserveFreePort();
    const starts = `${require("node:os").tmpdir()}/maipai-sidecar-test-starts-${port}`;
    require("node:fs").rmSync(starts, { force: true });
    registerSidecar({
      id: "dies-after-healthy",
      command: ["bun", "-e", `require("node:fs").appendFileSync(${JSON.stringify(starts)}, "x"); Bun.serve({ port: ${port}, fetch: () => new Response("ok") }); setTimeout(() => process.exit(1), 700);`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    const count = () => { try { return require("node:fs").readFileSync(starts, "utf8").length; } catch { return 0; } };
    try {
      await startSidecar("dies-after-healthy");
      await waitUntil(() => count() >= 2, 5_000);
      await new Promise((r) => setTimeout(r, 2_000));
      // First restart after 20 ms, the next one waits the full second step; without the fix this reads 5 or more.
      expect(count()).toBe(2);
    } finally {
      await stopSidecar("dies-after-healthy");
      require("node:fs").rmSync(starts, { force: true });
    }
  }, 15_000);
});

describe("a sidecar that crashed once and then stayed up", () => {
  test("gets the first backoff step again after it has been healthy for the stable time", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 50, backoffMs: [20, 60_000], stableUptimeMs: 300 });
    const port = reserveFreePort();
    const starts = `${require("node:os").tmpdir()}/maipai-sidecar-test-stable-${port}`;
    require("node:fs").rmSync(starts, { force: true });
    // Starts 1 and 3 exit after 700 ms; start 2 stays up for 2 s (longer than the stable time) and then exits.
    registerSidecar({
      id: "stable-then-dies",
      command: ["bun", "-e", `const fs = require("node:fs"); fs.appendFileSync(${JSON.stringify(starts)}, "x"); const n = fs.readFileSync(${JSON.stringify(starts)}, "utf8").length; Bun.serve({ port: ${port}, fetch: () => new Response("ok") }); setTimeout(() => process.exit(1), n === 2 ? 2_000 : n === 3 ? 600_000 : 700);`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    const count = () => { try { return require("node:fs").readFileSync(starts, "utf8").length; } catch { return 0; } };
    try {
      await startSidecar("stable-then-dies");
      // The third start can only come inside the wait when the second crash used the 20 ms step, not the 60 s one.
      await waitUntil(() => count() >= 3, 8_000);
    } finally {
      await stopSidecar("stable-then-dies");
      require("node:fs").rmSync(starts, { force: true });
    }
  }, 15_000);
});

describe("onDown tells the owner why a sidecar went down", () => {
  const serve = (port: number, extra = "") => ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") }); ${extra}`];
  test("an exit code, a deliberate stop with its reason, and Home stopping", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 50, backoffMs: [60_000] });
    const downs: SidecarDown[] = [];
    const a = reserveFreePort();
    registerSidecar({ id: "exits-3", command: serve(a, "setTimeout(() => process.exit(3), 700);"), port: a, healthUrl: `http://127.0.0.1:${a}`, onDown: (down) => downs.push(down) });
    await startSidecar("exits-3");
    await waitUntil(() => downs.length === 1, 5_000);
    expect(downs[0]).toEqual({ cause: "exit_code", code: 3 });
    await stopSidecar("exits-3");
    expect(downs).toHaveLength(1);

    const b = reserveFreePort();
    registerSidecar({ id: "stopped-on-purpose", command: serve(b), port: b, healthUrl: `http://127.0.0.1:${b}`, onDown: (down) => downs.push(down) });
    await startSidecar("stopped-on-purpose");
    await stopSidecar("stopped-on-purpose", "robots_off");
    expect(downs[1]).toEqual({ cause: "stopped", why: "robots_off" });

    const c = reserveFreePort();
    registerSidecar({ id: "home-stops", command: serve(c), port: c, healthUrl: `http://127.0.0.1:${c}`, onDown: (down) => downs.push(down) });
    await startSidecar("home-stops");
    __homeExitForTests();
    expect(downs[2]).toEqual({ cause: "home_stopping" });
    await waitUntil(async () => !(await fetch(`http://127.0.0.1:${c}`, { signal: AbortSignal.timeout(300) }).then(() => true, () => false)), 5_000);
  }, 20_000);
});

describe("registerGracefulExit", () => {
  test("kills every running sidecar's process on the exit event", async () => {
    const port = reserveFreePort();
    registerSidecar({
      id: "exit-victim",
      command: ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("ok") });`],
      port,
      healthUrl: `http://127.0.0.1:${port}`,
    });
    await startSidecar("exit-victim");
    expect(getSidecar("exit-victim")!.status).toBe("running");

    const before = new Set(process.listeners("exit"));
    registerGracefulExit();
    // Synthetic, not a real process exit: this invokes only the
    // listeners registerGracefulExit() attached to "exit", so the test
    // process itself keeps running - only the child sidecar process this
    // test spawned is expected to die. Never process.emit("exit"): that
    // also fires the run-temp cleanup listener (scripts/runTemp.ts),
    // which deletes the test data dir mid-file and fails every later
    // test with "SQLiteError: disk I/O error" (FLAKY-WATCHENGINE-01).
    const mine = process.listeners("exit").filter((listener) => !before.has(listener));
    expect(mine.length).toBeGreaterThan(0);
    for (const listener of mine) (listener as (code: number) => void)(0);

    await waitUntil(async () => {
      const up = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(300) }).then(() => true, () => false);
      return !up;
    }, 5_000);
  });
});

describe("GET /api/health", () => {
  test("requires a signed-in person and reports registered sidecars without local engines", async () => {
    __setStackClientForTests(null);
    const client = new TestClient();
    const anon = await client.get("/api/health");
    expect(anon.status).toBe(401);

    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    registerSidecar({ id: "reported", command: ["true"], port: 12345, startupOrder: 1 });
    const res = await client.get("/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sidecars: unknown[]; ok: boolean; engines: Record<string, { kind: string; alive: boolean | null; availability?: string; reason?: string | null }> };
    expect(body.sidecars).toEqual([{ id: "reported", status: "stopped", baseUrl: "http://127.0.0.1:12345" }]);
    // No Stack is configured, so model roles are unavailable even though
    // the unrelated registered sidecar is merely stopped.
    expect(body.ok).toBe(false);
    expect(body.engines.chat!.alive).toBe(false);
    expect(body.engines.chat!.kind).toBe("failed");
    expect(body.engines.chat!.availability).toBe("unavailable");
    expect(body.engines.chat!.reason).toBe("failed_start");
    expect(body.engines.embed!.kind).toBe("failed");
    expect(body.engines.background!.kind).toBe("failed");

    // The OpenAPI response is the public contract for this route. Keep its
    // engine list aligned with the real payload so generated clients can
    // see the background engine too.
    type OpenApiSchemaShape = { properties?: Record<string, OpenApiSchemaShape> };
    const openapi = await (await client.get("/api/openapi.json")).json() as {
      paths: Record<string, {
        get?: {
          responses: Record<string, {
            content?: Record<string, {
              schema?: OpenApiSchemaShape;
            }>;
          }>;
        };
      }>;
    };
    const healthSchema = openapi.paths["/api/health"]?.get?.responses["200"]?.content?.["application/json"]?.schema;
    expect(healthSchema?.properties?.engines?.properties).toHaveProperty("background");
    expect(healthSchema?.properties?.engines?.properties?.chat?.properties).toHaveProperty("availability");
    expect(healthSchema?.properties?.engines?.properties?.chat?.properties).toHaveProperty("reason");
  });

  test("reports that the Stack is required when none is configured", async () => {
    __setStackClientForTests(null);
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const body = (await (await client.get("/api/health")).json()) as { ok: boolean; engines: { chat: { kind: string; alive: boolean | null; availability: string; reason: string | null } } };
    expect(body.ok).toBe(false);
    expect(body.engines.chat.kind).toBe("failed");
    expect(body.engines.chat.alive).toBe(false);
    expect(body.engines.chat.availability).toBe("unavailable");
    expect(body.engines.chat.reason).toBe("failed_start");
  });
});

describe("probeAlive (what the Health page asks)", () => {
  // The 2026-09-07 Health-page bug in one assertion: a cached client to a
  // server that has since stopped must probe false, not read as fine. The
  // server is an external fixture, because Home no longer spawns chat.
  test("a stale client to a stopped server probes false", async () => {
    __setStackClientForTests(null);
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const stub = startStubLlmServer(0);
    process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
    try {
      const staleClient = await getChatClient();
      expect(await probeAlive(staleClient)).toBe(true);
      await stub.stop();
      await waitUntil(async () => (await probeAlive(staleClient)) === false);
    } finally {
      __resetLlmSupervisorForTests();
      delete process.env.MAIPAI_LLAMA_SERVER_URL;
    }
  }, 10_000);

  test("nothing to probe is null, not a failure", async () => {
    expect(await probeAlive(null)).toBeNull();
  });
});

describe("watchEngine (the engines' auto-heal)", () => {
  // #73: a supervisor's stop is SIGTERM, then SIGKILL after its timeout.
  // The child ignores SIGTERM and says so on stdout before the stop is
  // sent (a SIGTERM that lands before the handler is installed would
  // end the child politely and prove nothing).
  test("escalates a supervisor stop to SIGKILL after its timeout", async () => {
    const proc = Bun.spawn(["bun", "-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdout: "pipe" });
    const reader = proc.stdout.getReader();
    let seen = "";
    while (!seen.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    const watch = watchEngine({ proc, role: "stop-timeout", label: "the test engine", healthCheck: async () => true, drop: () => {}, respawn: async () => {}, title: "Test engine stopped" });
    await watch.stop(200);
    expect(proc.signalCode).toBe("SIGKILL");
  });
  // Real child processes, real SIGKILLs, real health fetches - the same
  // "no mocked child_process" rule the rest of this file follows. A
  // watched process is one of this suite's own throwaway servers, and
  // `respawn` here records the call and spawns a replacement the way a
  // supervisor's get*Client() would.
  // One port per test: these servers carry no `--port` flag for
  // freePort() to match, so a process from the previous test that has
  // not finished exiting yet would otherwise still hold the port.
  // FLAKE-PORT-01 (issue 137): a fixed base (39240, incremented per
  // test) avoided self-collision within one file but was the identical
  // sequence in every concurrent `bun test` process on the machine -
  // two worktrees running this file at once bound the exact same
  // numbers. Reserved fresh instead.
  let port = 0;
  beforeEach(() => {
    port = reserveFreePort();
  });
  function serve(): Promise<Bun.Subprocess> {
    const p = port;
    return spawnAndWaitHealthy({
      command: ["bun", "-e", `Bun.serve({ port: ${p}, fetch: () => Response.json({ status: "ok" }) });`],
      healthCheck: () => fetch(`http://127.0.0.1:${p}`).then((r) => r.ok, () => false),
      label: "watched server",
    });
  }
  const health = () => fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(500) }).then((r) => r.ok, () => false);

  test("a SIGKILLed engine healed inside the notice delay raises no Repairs issue", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [20], diedNoticeDelayMs: 1_000 });
    const proc = await serve();
    let dropped = 0;
    const replacement: { proc: Bun.Subprocess | null } = { proc: null };
    watchEngine({
      proc,
      role: "test",
      label: "the test engine",
      healthCheck: health,
      drop: () => void dropped++,
      // A supervisor's real respawn spawns AND watches the replacement;
      // the watch on the new process is what closes out the death.
      respawn: async () => {
        replacement.proc = await serve();
        watchEngine({ proc: replacement.proc, role: "test", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => {}, title: "Test engine stopped" });
      },
      title: "Test engine stopped",
    });
    try {
      process.kill(proc.pid, "SIGKILL");
      await waitUntil(() => replacement.proc !== null);
      expect(dropped).toBe(1);
      await new Promise((r) => setTimeout(r, 1_100));
      expect(listIssues({ includeResolved: true }).filter((i) => i.source === "test-engine" && i.key === "died")).toHaveLength(0);
      expect(db.select().from(notificationDeliveries).all().filter((row) => row.typeId === "repairs.new")).toHaveLength(0);
    } finally {
      replacement.proc?.kill();
      await replacement.proc?.exited;
    }
  }, 10_000);

  test("an outage that lasts through the notice delay raises one died issue", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [500], diedNoticeDelayMs: 100, healthPollMs: 1000 });
    const proc = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 60000)"]);
    watchEngine({ proc, role: "delayed", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => new Promise<void>(() => {}), title: "Test engine stopped" });
    process.kill(proc.pid, "SIGKILL");
    await waitUntil(() => listIssues().some((i) => i.source === "delayed-engine" && i.key === "died"));
    const all = listIssues({ includeResolved: true }).filter((i) => i.source === "delayed-engine" && i.key === "died");
    expect(all).toHaveLength(1);
    expect(all[0]!.detail).toContain("starting it again");
    // raiseIssue() emits repairs.new exactly once on the transition into
    // an open error issue (issues.ts); this test's fixture has no people
    // to receive a persisted notification delivery row.
    cancelEngineRespawn("delayed");
  }, 10_000);

  test("the crash cap raises immediately without waiting for the died notice delay", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [10], diedNoticeDelayMs: 60_000 });
    let active = true;
    const procs: Bun.Subprocess[] = [];
    const crashy = async (): Promise<void> => {
      if (!active) return;
      const next = Bun.spawn(["bun", "-e", "process.exit(1)"]);
      procs.push(next);
      watchEngine({ proc: next, role: "instant-cap", label: "the cap engine", healthCheck: async () => true, drop: () => {}, respawn: crashy, title: "Cap engine stopped" });
    };
    const first = Bun.spawn(["bun", "-e", "process.exit(1)"]);
    procs.push(first);
    watchEngine({ proc: first, role: "instant-cap", label: "the cap engine", healthCheck: async () => true, drop: () => {}, respawn: crashy, title: "Cap engine stopped" });
    try {
      await waitUntil(() => listIssues().some((i) => i.source === "instant-cap-engine" && i.detail.includes("keeps stopping")));
      expect(listIssues().some((i) => i.source === "instant-cap-engine")).toBe(true);
    } finally {
      active = false;
      cancelEngineRespawn("instant-cap");
      for (const child of procs) { child.kill(); await child.exited; }
    }
  }, 10_000);

  test("a rejected respawn raises immediately without waiting for the died notice delay", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [10], diedNoticeDelayMs: 60_000 });
    const proc = await serve();
    watchEngine({ proc, role: "instant-reject", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => { throw new Error("spawn rejected"); }, title: "Test engine stopped" });
    process.kill(proc.pid, "SIGKILL");
    await waitUntil(() => listIssues().some((i) => i.source === "instant-reject-engine" && i.key === "died"));
    const issue = listIssues().find((i) => i.source === "instant-reject-engine" && i.key === "died")!;
    expect(issue.detail).toContain("spawn rejected");
    cancelEngineRespawn("instant-reject");
  }, 10_000);

  test("a deliberate stop is never reported or respawned", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [50] });
    const proc = await serve();
    let respawns = 0;
    const watch = watchEngine({ proc, role: "test", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => void respawns++, title: "Test engine stopped" });
    watch.stop();
    await proc.exited;
    await new Promise((r) => setTimeout(r, 300));
    expect(respawns).toBe(0);
    expect(listIssues().some((i) => i.source === "test-engine")).toBe(false);
  });

  test("markDown() on an engine that is really dead, and the exit that follows, count as one death, not two", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [50] });
    const proc = await serve();
    let dropped = 0;
    let respawns = 0;
    const watch = watchEngine({ proc, role: "test", label: "the test engine", healthCheck: health, drop: () => void dropped++, respawn: async () => void respawns++, title: "Test engine stopped" });
    process.kill(proc.pid, "SIGKILL");
    watch.markDown("stopped answering (could not reach it)");
    await proc.exited;
    await waitUntil(() => respawns === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(dropped).toBe(1);
    expect(respawns).toBe(1);
  });

  // A code review (2026-09-07): a client that disconnected before the
  // engine answered fails with the same "could not reach" a dead engine
  // does. On that word alone, the engine must not be killed for everyone.
  test("markDown() on an engine that still answers health checks is ignored", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [50] });
    const proc = await serve();
    let dropped = 0;
    const watch = watchEngine({ proc, role: "test", label: "the test engine", healthCheck: health, drop: () => void dropped++, respawn: async () => {}, title: "Test engine stopped" });
    try {
      watch.markDown("stopped answering (could not reach it)");
      await new Promise((r) => setTimeout(r, 300));
      expect(dropped).toBe(0);
      expect(proc.exitCode).toBeNull();
      expect(listIssues().some((i) => i.source === "test-engine")).toBe(false);
    } finally {
      watch.stop();
      await proc.exited;
    }
  });

  // A code review (2026-09-07): an admin's stop landing inside the
  // backoff window used to let the armed respawn fire anyway, count its
  // own "it is stopped" rejection as a crash, and walk the role to
  // "gave up" for an action that was never a failure.
  test("a deliberate stop inside the backoff window cancels the armed respawn", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [200] });
    const proc = await serve();
    let respawns = 0;
    watchEngine({ proc, role: "test", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => void respawns++, title: "Test engine stopped" });
    process.kill(proc.pid, "SIGKILL");
    await proc.exited;
    await waitUntil(() => engineRespawnState("test") === "pending");
    cancelEngineRespawn("test"); // what stopChatBackend()/restartChatBackend() call
    await new Promise((r) => setTimeout(r, 400));
    expect(respawns).toBe(0);
    expect(engineRespawnState("test")).toBeNull();
  });

  test("a respawn that fails is not retried on a timer: the issue says why and keeps the Start-it-again fix", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [20] });
    const proc = await serve();
    let respawns = 0;
    watchEngine({
      proc,
      role: "test",
      label: "the test engine",
      healthCheck: health,
      drop: () => {},
      respawn: async () => {
        respawns++;
        throw new Error("the test engine is stopped - restart it from Household");
      },
      title: "Test engine stopped",
    });
    process.kill(proc.pid, "SIGKILL");
    await waitUntil(() => engineRespawnState("test") === "gave_up");
    await new Promise((r) => setTimeout(r, 200));
    expect(respawns).toBe(1);
    const issue = listIssues().find((i) => i.source === "test-engine")!;
    expect(issue.detail).toContain("could not: the test engine is stopped");
    expect(issue.fix?.action).toBe("restart_engine:test");
  });

  test("a fresh healthy spawn clears a prior gave-up state and its issue, whoever started it", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [20] });
    const first = await serve();
    watchEngine({ proc: first, role: "test", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => { throw new Error("no"); }, title: "Test engine stopped" });
    process.kill(first.pid, "SIGKILL");
    await waitUntil(() => engineRespawnState("test") === "gave_up");
    // An admin restart, say: a new healthy process, watched again.
    const second = await serve();
    const watch = watchEngine({ proc: second, role: "test", label: "the test engine", healthCheck: health, drop: () => {}, respawn: async () => {}, title: "Test engine stopped" });
    try {
      expect(engineRespawnState("test")).toBeNull();
      expect(listIssues().some((i) => i.source === "test-engine")).toBe(false);
    } finally {
      watch.stop();
      await second.exited;
    }
  });

  test("a live process that stops answering health checks is treated as down and killed", async () => {
    __setSidecarTimingForTestsOnly({ healthPollMs: 30, backoffMs: [50], diedNoticeDelayMs: 100 });
    const proc = await serve();
    let healthy = true;
    let respawns = 0;
    watchEngine({ proc, role: "test", label: "the test engine", healthCheck: async () => healthy, drop: () => {}, respawn: async () => void respawns++, title: "Test engine stopped" });
    healthy = false;
    await waitUntil(() => respawns === 1);
    await proc.exited;
    expect(proc.exitCode ?? proc.signalCode).not.toBeNull();
    await new Promise((r) => setTimeout(r, 150));
  });

  test("a crash loop stops after five respawns in ten minutes and leaves a one-click fix", async () => {
    __setSidecarTimingForTestsOnly({ backoffMs: [10] });
    let respawns = 0;
    let testActive = true;
    const procs: Bun.Subprocess[] = [];
    // Each respawn hands back a process that dies at once, watched again -
    // the shape a supervisor's get*Client() produces for a binary that
    // keeps crashing. The fix handler below calls this fresh with an
    // empty history, so it genuinely crash-loops again if the underlying
    // command is still broken - correct auto-heal behavior, but a code
    // review (2026-09-07) found the ORIGINAL version of this test let
    // that second loop keep spawning real processes past the test's own
    // lifetime. `testActive` is this test's own teardown flag, not
    // anything sidecars.ts exposes: once false, a respawn already
    // in flight becomes a no-op instead of starting another cycle.
    async function crashy(): Promise<void> {
      if (!testActive) return;
      respawns++;
      const proc = Bun.spawn(["bun", "-e", "process.exit(1)"]);
      procs.push(proc);
      watchEngine({ proc, role: "loop", label: "the looping engine", healthCheck: async () => true, drop: () => {}, respawn: crashy, title: "Looping engine stopped" });
    }
    const first = Bun.spawn(["bun", "-e", "process.exit(1)"]);
    procs.push(first);
    watchEngine({ proc: first, role: "loop", label: "the looping engine", healthCheck: async () => true, drop: () => {}, respawn: crashy, title: "Looping engine stopped" });
    try {
      await waitUntil(() => listIssues().some((i) => i.source === "loop-engine" && i.fix !== null), 10_000);
      const count = respawns;
      await new Promise((r) => setTimeout(r, 300));
      expect(respawns).toBe(count); // no longer trying on its own
      expect(respawns).toBe(5);
      const issue = listIssues().find((i) => i.source === "loop-engine")!;
      expect(issue.detail).toContain("keeps stopping");
      expect(issue.fix?.action).toBe("restart_engine:loop");
      // The fix is a real respawn, counted fresh.
      const fixed = await fixIssue(issue.id);
      expect(fixed.ok).toBe(true);
      expect(respawns).toBe(6);
    } finally {
      testActive = false;
      cancelEngineRespawn("loop");
      for (const proc of procs) {
        proc.kill();
        await proc.exited;
      }
    }
  }, 15_000);
});

// A real, separate child process (not Bun.serve() in this test process
// itself - freePort kills by pid, and killing the test runner's own pid
// would kill the whole suite) proves the actual mechanism this guards
// against the live incident lib/sidecars.ts's own header documents: an
// orphaned process left bound to a fixed port after a `--hot` reload
// wiped a supervisor's tracking - now gated on ENGINE-PORT-01's own
// ownership record (dev.md 2026-09-23, "The generation_failed outage
// on the new path was a killed engine, not a prompt shape"). Module
// scope: both the freePort and engineHealthKind describe blocks below
// use it.
async function spawnRealListener(port: number, replyText: string): Promise<Bun.Subprocess> {
  const child = Bun.spawn(
    ["bun", "-e", `Bun.serve({ port: ${port}, fetch: () => new Response("${replyText}") });`, "--port", String(port)],
    { stdout: "ignore", stderr: "ignore" },
  );
  const deadline = Date.now() + 5_000;
  let up = false;
  while (Date.now() < deadline && !up) {
    up = await fetch(`http://127.0.0.1:${port}`)
      .then(() => true)
      .catch(() => false);
    if (!up) await new Promise((r) => setTimeout(r, 50));
  }
  expect(up).toBe(true);
  return child;
}

describe("freePort", () => {
  test("blocked-port fix refuses to signal a pid whose identity changed", () => {
    const port = reserveFreePort();
    __blockPortForTests(port, 987650);
    __setFreePortProcessFactsForTests(() => ({ command: "replacement process", startedAtMs: Date.now() }));
    const kill = spyOn(process, "kill");
    try {
      expect(() => stopBlockedPortHolder(port)).toThrow(/has changed/);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });
  beforeEach(() => {
    __resetPortOwnershipForTests();
  });

  test("kills a pid this install's own record names as its previous instance, and frees the port", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "ok");
    try {
      // Simulates a real prior spawn: spawnAndWaitHealthy() would have
      // called this itself once the health check passed. child.pid is
      // the exact pid `ps` will find bound to the port.
      __recordOwnedPortForTests(port, child.pid);

      await freePort(port);

      await expect(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
      expect(blockedPortReason(port)).toBeUndefined();

      const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("new") });
      try {
        const res = await fetch(`http://127.0.0.1:${port}`);
        expect(await res.text()).toBe("new");
      } finally {
        server.stop(true);
      }
    } finally {
      child.kill();
    }
  }, 10_000);

  // A code review caught the bootstrap gap this test proves is closed: an
  // install upgrading to this fix has no record yet for a port it has
  // spawned onto for months, so a genuine crash orphan sitting there the
  // moment this ships must still be recoverable - the old (unsafe, but
  // self-healing) behavior for exactly this one case, until the next
  // successful spawn records real ownership.
  test("a port with no ownership record at all is treated as a legacy orphan and killed (the bootstrap fallback)", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "legacy orphan, never recorded");
    try {
      await freePort(port);

      await expect(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
      expect(blockedPortReason(port)).toBeUndefined();
    } finally {
      child.kill();
    }
  }, 10_000);

  // ENGINE-AVAIL-04c deliberately changes ENGINE-PORT-01: Home owns its
  // engine ports and reaps a different, identity-checked holder.
  test("reaps a live listener when the ownership record names a different pid", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "not the recorded pid");
    try {
      __recordOwnedPortForTests(port, child.pid + 1);

      await freePort(port);
      await expect(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
      expect(blockedPortReason(port)).toBeUndefined();
    } finally {
      child.kill();
    }
  }, 10_000);

  test("leaves a non-permitted holder blocked", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "cannot be reaped");
    try {
      __recordOwnedPortForTests(port, child.pid + 1);
      __setFreePortKillForTests(() => { throw Object.assign(new Error("denied"), { code: "EPERM" }); });
      await expect(freePort(port)).rejects.toThrow(ForeignPortHolderError);
      expect(blockedPortReason(port)?.pid).toBe(child.pid);
    } finally {
      child.kill();
    }
  }, 10_000);

  test("does not signal when the process identity changes after the scan", async () => {
    const signals: unknown[][] = [];
    __setFreePortProcessFactsForTests(() => ({ command: "different process", startedAtMs: 1000 }));
    __setFreePortKillForTests((pid, signal) => { signals.push([pid, signal]); });
    await expect(killWithIdentityCheck(424242, { command: "bun --port 1234", startedAtMs: 1000 })).resolves.toBe("identity_changed");
    expect(signals).toHaveLength(0);
  });

  test("never signals the hub process even if the scan matches it", async () => {
    const signals: unknown[][] = [];
    __setFreePortProcessScanForTests(async () => [{ pid: process.pid, command: "bun --port 1234" }]);
    __setFreePortProcessFactsForTests(() => ({ command: "bun --port 1234", startedAtMs: Date.now() - 1000 }));
    __setFreePortKillForTests((pid, signal) => { signals.push([pid, signal]); });
    await freePort(1234);
    expect(signals).toHaveLength(0);
  });

  test("logs the owned pid as reaped only after the kill succeeds", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "owned wording");
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      __recordOwnedPortForTests(port, child.pid);
      await freePort(port);
      expect(error.mock.calls.some(([line]) => String(line).includes(`reaped pid ${child.pid}`) && String(line).includes("an orphan this install spawned previously"))).toBe(true);
    } finally {
      error.mockRestore();
      child.kill();
    }
  }, 10_000);

  test("a port nothing is listening on is a safe no-op", async () => {
    // reserveFreePort() binds then releases: the reservation is stale by
    // the time freePort() runs a moment later, which is exactly the
    // "nothing is listening" state this test wants, and it never risks
    // colliding with a concurrent process's own genuinely fixed port.
    await expect(freePort(reserveFreePort())).resolves.toBeUndefined();
  });

  // A code review (2026-09-04, before this file existed) found the
  // original matcher used a plain substring test - true for "--port
  // 87889" when freeing port 8788, since 8788 is a numeric prefix of it.
  test("never kills a process whose port has the target port as a numeric prefix", async () => {
    // FLAKE-PORT-01 (issue 137): decoyPort is a real, ephemeral,
    // reserved port; targetPort is derived as its own numeric prefix
    // (drop the last digit) so the two stay in the exact relationship
    // this test proves matters, without a fixed literal either could
    // collide with a concurrent process on.
    const decoyPort = reserveFreePort();
    const targetPort = Math.floor(decoyPort / 10);
    const decoy = Bun.spawn(
      ["bun", "-e", `Bun.serve({ port: ${decoyPort}, fetch: () => new Response("decoy") });`, "--port", String(decoyPort)],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      const deadline = Date.now() + 5_000;
      let up = false;
      while (Date.now() < deadline && !up) {
        up = await fetch(`http://127.0.0.1:${decoyPort}`)
          .then(() => true)
          .catch(() => false);
        if (!up) await new Promise((r) => setTimeout(r, 50));
      }
      expect(up).toBe(true);

      await freePort(targetPort);

      const res = await fetch(`http://127.0.0.1:${decoyPort}`);
      expect(await res.text()).toBe("decoy");
    } finally {
      decoy.kill();
    }
  }, 10_000);
});

// ENGINE-PORT-01's own BACKLOG row: "the health list carries the
// condition" - engineHealthKind() is what every probe*Engine() function
// calls to build GET /api/health's own per-engine
// `kind`, so this is the one place that check is provable without a
// live spawn.
describe("engineHealthKind: a blocked port reports \"blocked\"", () => {
  beforeEach(() => {
    __resetPortOwnershipForTests();
  });

  test("a port freePort() refused to touch reads back as blocked", async () => {
    const port = reserveFreePort();
    const child = await spawnRealListener(port, "blocked for this test");
    try {
      // A mismatched record, the same shape the real incident's steady
      // state has (ownership already established) - the bootstrap
      // fallback above would otherwise just kill this and never block.
      __recordOwnedPortForTests(port, child.pid + 1);
      __setFreePortKillForTests(() => { throw Object.assign(new Error("denied"), { code: "EPERM" }); });
      await expect(freePort(port)).rejects.toThrow(ForeignPortHolderError);
      expect(engineHealthKind("chat", "spawned", port)).toBe("blocked");
    } finally {
      child.kill();
    }
  }, 10_000);

  test("a port with no blocked reading falls through to the ordinary kind", () => {
    expect(engineHealthKind("chat", "spawned", 39179)).toBe("spawned");
  });

  test("with no port given at all (a role with no fixed port), behaves exactly as before ENGINE-PORT-01", () => {
    expect(engineHealthKind("chat", "spawned")).toBe("spawned");
  });
});

describe("sweepOrphanProcesses", () => {
  // A unique marker embedded in the script text itself (part of `ps
  // aux`'s own argv output for a `bun -e <script>` invocation) stands in
  // for a real installed engine's absolute path - the actual match
  // target in production (lib/llmSupervisor.ts's sweepOrphanEngineProcesses()
  // matches on `enginesDir`).
  test("kills every process whose command line contains the match string, and returns the count", async () => {
    const marker = `maipai-orphan-test-${crypto.randomUUID()}`;
    const orphan = Bun.spawn(["bun", "-e", `/* ${marker} */ setTimeout(() => {}, 60000);`], { stdout: "ignore", stderr: "ignore" });
    try {
      // Give `ps` a moment to actually see the new process.
      await new Promise((r) => setTimeout(r, 200));
      const killed = await sweepOrphanProcesses(marker);
      expect(killed).toBe(1);

      // `.exited` (not the `.exitCode` property, which Bun doesn't
      // always populate for a death it didn't itself initiate via
      // `.kill()`) is what actually confirms the OS process is gone.
      const exitSignal = await Promise.race([
        orphan.exited,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000)),
      ]);
      expect(exitSignal).not.toBeNull();
    } finally {
      orphan.kill();
    }
  }, 10_000);

  test("a match string nothing's command line contains kills nothing", async () => {
    const killed = await sweepOrphanProcesses(`maipai-orphan-test-nothing-matches-${crypto.randomUUID()}`);
    expect(killed).toBe(0);
  });

  // Fix A2 (docs/dev.md's 2026-09-07 incident note): a matching process
  // whose pid is explicitly excluded survives - the mechanism that keeps
  // a `bun --hot` reload's own re-run of this exact sweep from SIGKILLing
  // its own still-healthy chat/embed/tts engines, which is what let ten
  // reloads in one evening respawn qwen3-8b eleven times and kill a reply
  // mid-turn.
  test("excludePids protects a matching process from being killed", async () => {
    const marker = `maipai-orphan-test-${crypto.randomUUID()}`;
    const survivor = Bun.spawn(["bun", "-e", `/* ${marker} */ setTimeout(() => {}, 60000);`], { stdout: "ignore", stderr: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 200));
      const killed = await sweepOrphanProcesses(marker, { excludePids: [survivor.pid] });
      expect(killed).toBe(0);
      expect(survivor.exitCode).toBeNull();
    } finally {
      survivor.kill();
    }
  }, 10_000);

  // Deliberately NOT tested with a broad pattern like the current
  // process's own binary name ("bun"): on this machine, several other
  // sessions' real bun processes are commonly running at the same time,
  // and matching that loosely would SIGKILL them too - the self-
  // exclusion (`pid !== process.pid` in the implementation) only protects
  // against matching this exact pid, not every process sharing a runtime.
  // The two tests above already prove targeted, marker-based matching
  // kills exactly (and only) what it should.
});
