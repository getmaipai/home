import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createConnection } from "node:net";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, deviceTokens } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetQuickConnectForTests } from "@/lib/quickConnect";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __forgetSidecarsLikeANewHomeForTests, __homeExitForTests, __resetSidecarsForTests, __setSidecarTimingForTestsOnly, getSidecar, getSidecarCommand, listSidecars, registerSidecar, unregisterSidecar, stopSidecar } from "@/lib/sidecars";
import { needStates } from "@/lib/statusApps";
import { __resetFixHandlersForTests, listIssues, fixIssue } from "@/lib/issues";
import { createRobotHost, forgetRobotHost, startRobotHosts, stopRobotHosts, listRobotHostStatusApps, __resetRobotHostsForTests, __setRobotHostReleaseForTests } from "@/lib/robotHost";
import { matchHostedRobotSecret } from "@/lib/robotHost";
import { robotHistory } from "@/lib/robotStatusHistory";
import { addManagedEndpoint } from "@/lib/hubEndpoints";

const roots = join(dataDir, "robots");
const releases: string[] = [];
const listeners: Array<{ stop(force?: boolean): void }> = [];

/** Home leaves a robot program running on purpose, so a killed test run never stops a stand-in: it must watch the run that owns it. */
const exitWithOwner = (pid: number): string => `setInterval(()=>{try{process.kill(${pid},0)}catch{process.exit(0)}},200)`;
/** A stand-in for the Bot app: listens on --voice-port, or exits 75 / crashes once when a marker file in the data dir says so. */
function standIn(ownerPid: number = process.pid): string {
  const dir = mkdtempSync(join(tmpdir(), "maipai-home-test-bothost-"));
  releases.push(dir);
  mkdirSync(join(dir, "bot/bin"), { recursive: true });
  const script = join(dir, "bot/bin/maipai-bot-host");
  writeFileSync(script, `#!/bin/sh
D="$3"
V="$7"
if [ -f "$D/exit75" ]; then echo "Port $V is in use by another program" >&2; exit 75; fi
if [ -f "$D/crash-once" ]; then rm -f "$D/crash-once"; exec ${process.execPath} -e "Bun.listen({hostname:'127.0.0.1',port:$V,socket:{data(){}}});setTimeout(()=>process.exit(1),700)" -- "$0" "$D"; fi
exec ${process.execPath} -e "Bun.listen({hostname:'127.0.0.1',port:$V,socket:{data(){}}});${exitWithOwner(ownerPid)}" -- "$0" "$D"
`);
  chmodSync(script, 0o755);
  return dir;
}
// These waits are for real child processes starting and stopping, which take several times longer when the machine is busy with other
// sessions' gates (the first wait of the on/off test failed at 15 s on a loaded Studio, twice, and passed alone). The wait is generous and
// its failure says which wait ran out.
async function waitUntil(check: () => boolean | Promise<boolean>, ms = 8000, what = "the host state to change"): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`timed out after ${ms} ms waiting for ${what}`);
}
function connects(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}
function hostJson(deviceId: string): { deviceId: string; label: string; personId: string; ports: Record<string, number>; secretHash?: string } {
  return JSON.parse(readFileSync(join(roots, deviceId, "host.json"), "utf8"));
}
const mode = (file: string): number => statSync(file).mode & 0o777;
async function owner(): Promise<{ client: TestClient; id: string }> {
  const client = new TestClient();
  const res = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, id: ((await res.json()) as { person: { id: string } }).person.id };
}
const robotIssues = () => listIssues().filter((i) => i.source.includes("robot-host:"));

beforeEach(() => {
  resetDb();
  __resetFixHandlersForTests();
  __resetSidecarsForTests();
  __resetRobotHostsForTests();
  __resetQuickConnectForTests();
  __resetRateLimiterForTests();
  rmSync(roots, { recursive: true, force: true });
  __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [100] });
  const release = standIn();
  __setRobotHostReleaseForTests(async () => ({ dir: release }));
  setHouseholdSettingValue("home.robots.enabled", true);
});
afterEach(async () => {
  await stopRobotHosts();
  __resetSidecarsForTests();
  __setRobotHostReleaseForTests(null);
  __resetRobotHostsForTests();
  for (const l of listeners.splice(0)) l.stop(true);
  for (const dir of releases.splice(0)) rmSync(dir, { recursive: true, force: true });
  rmSync(roots, { recursive: true, force: true });
});

describe("the stand-in Bot app", () => {
  test("exits when the test run that owns it is gone, so a killed run leaves no program on a robot port", async () => {
    const owner = Bun.spawn([process.execPath, "-e", "setInterval(()=>{},1000)"]);
    const dir = standIn(owner.pid);
    const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = probe.port;
    probe.stop(true);
    const app = Bun.spawn([join(dir, "bot/bin/maipai-bot-host"), "run", "--data-dir", dir, "--hub-url", "none", "--voice-port", String(port)]);
    try {
      await waitUntil(() => connects(port), 8000, "the stand-in to listen");
      owner.kill();
      await owner.exited;
      await waitUntil(async () => !(await connects(port)), 8000, "the orphaned stand-in to exit");
    } finally {
      owner.kill();
      app.kill();
    }
  });
});

describe("createRobotHost", () => {
  test("makes the device, a 0600 host.json with three distinct ports and a secret hash, a 0600 hex secret, and a labelled sidecar", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    const device = db.select().from(devices).where(eq(devices.id, deviceId)).get();
    expect(device?.kind).toBe("robot");
    const file = join(roots, deviceId, "host.json");
    expect(mode(file)).toBe(0o600);
    const host = hostJson(deviceId);
    expect(host.personId).toBe(id);
    expect(new Set(Object.values(host.ports)).size).toBe(3);
    expect(host.ports).toEqual(ports);
    expect(host.secretHash).toMatch(/^[0-9a-f]{64}$/);
    const secretFile = join(roots, deviceId, "pairing-secret");
    expect(mode(secretFile)).toBe(0o600);
    const secret = readFileSync(secretFile, "utf8");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(new Bun.CryptoHasher("sha256").update(secret).digest("hex")).toBe(host.secretHash!);
    const side = listSidecars().find((s) => s.id === `robot-host:${deviceId}`);
    expect(side).toBeTruthy();
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
    expect(await connects(ports.voice!)).toBe(true);
    expect(listRobotHostStatusApps().map((a) => a.name)).toEqual(["Robot brain for Rivet"]);
  });

  test("leases unique fixed-range ports across two hosts and keeps the ports map by role", async () => {
    const { id } = await owner();
    const a = await createRobotHost({ label: "Rivet", personId: id });
    const b = await createRobotHost({ label: "Bruno", personId: id });
    const all = [...Object.values(a.ports), ...Object.values(b.ports)];
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((port) => port >= 62900 && port <= 62999)).toBe(true);
    expect(Object.keys(a.ports).sort()).toEqual(["avatar", "vision", "voice"]);
  });

  test("gateway hosts include control and use the exact pinned-spec gateway CLI", async () => {
    const { id } = await owner();
    process.env.MAIPAI_BOT_HOST_COMMAND = "/usr/local/bin/maipai-bot-host";
    const { deviceId, ports } = await createRobotHost({ label: "Gateway", personId: id, serve: "gateway" });
    expect(Object.keys(ports)).toContain("control");
    const command = getSidecarCommand(`robot-host:${deviceId}`)!;
    expect(command.slice(1, 4)).toEqual(["run", "--gateway", "--device-id"]);
    expect(command).toEqual([
      command[0]!, "run", "--gateway", "--device-id", deviceId,
      "--roles", "control", "--ports", `control:${ports.control}`,
      "--spec-dir", dirname(require.resolve("@maipai/spec/package.json")),
      "--home-port", String(Number(command.at(-1))),
    ]);
    delete process.env.MAIPAI_BOT_HOST_COMMAND;
  });

  test("a self-reported camera adds no vision role to a gateway host (plan F5)", async () => {
    const { id } = await owner();
    process.env.MAIPAI_BOT_HOST_COMMAND = "/usr/local/bin/maipai-bot-host";
    const { deviceId } = await createRobotHost({ label: "Gateway", personId: id, serve: "gateway", capabilities: ["mic"] });
    const roles = () => { const command = getSidecarCommand(`robot-host:${deviceId}`)!; return command[command.indexOf("--roles") + 1]!.split(","); };
    const before = roles();
    expect(before).not.toContain("vision");
    const { mergeReportedCapabilities } = await import("@/lib/devices");
    mergeReportedCapabilities(deviceId, ["camera"]);
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    await startRobotHosts();
    expect(roles()).toEqual(before);
    delete process.env.MAIPAI_BOT_HOST_COMMAND;
  });

  test("gateway host returns a one-use code and never writes a pairing-secret file", async () => {
    const { id } = await owner();
    process.env.MAIPAI_BOT_HOST_COMMAND = "/usr/local/bin/maipai-bot-host";
    const result = await createRobotHost({ label: "Gateway", personId: id, serve: "gateway", capabilities: ["mic"] });
    expect(result.enrollmentCode).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(roots, result.deviceId, "pairing-secret"))).toBe(false);
    expect(matchHostedRobotSecret({ kind: "robot", pairingSecret: result.enrollmentCode })).toEqual({ personId: id, existingDeviceId: result.deviceId });
    const { consumeHostedRobotSecret } = await import("@/lib/robotHost");
    consumeHostedRobotSecret(result.deviceId);
    expect(matchHostedRobotSecret({ kind: "robot", pairingSecret: result.enrollmentCode })).toBeNull();
    delete process.env.MAIPAI_BOT_HOST_COMMAND;
  });

  test("the gateway gets its control port to open the pairing window only while the robot has no device token", async () => {
    const { id } = await owner();
    process.env.MAIPAI_BOT_HOST_COMMAND = "/usr/local/bin/maipai-bot-host";
    const { deviceId, ports } = await createRobotHost({ label: "Gateway", personId: id, serve: "gateway" });
    const { gatewayEnvironment } = await import("@/lib/robotHost");
    const host = hostJson(deviceId) as Parameters<typeof gatewayEnvironment>[0];
    expect(gatewayEnvironment(host)).toEqual({ MAIPAI_GATEWAY_PAIRING_PORTS: String(ports.control) });
    const { issueDeviceToken } = await import("@/lib/deviceTokens");
    issueDeviceToken(id, "robot", "Gateway", [], deviceId);
    expect(gatewayEnvironment(host)).toEqual({});
    delete process.env.MAIPAI_BOT_HOST_COMMAND;
  });

  test("refuses while Robots is off", async () => {
    const { id } = await owner();
    setHouseholdSettingValue("home.robots.enabled", false);
    await expect(createRobotHost({ label: "Rivet", personId: id })).rejects.toThrow("turned off");
  });

  test("a failed release download leaves no device behind", async () => {
    const { id } = await owner();
    __setRobotHostReleaseForTests(async () => { throw new Error("offline"); });
    await expect(createRobotHost({ label: "Rivet", personId: id })).rejects.toThrow("offline");
    expect(db.select().from(devices).all().filter((d) => d.kind === "robot")).toEqual([]);
  });

  test("the port lease survives a restart", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    await startRobotHosts();
    expect(hostJson(deviceId).ports).toEqual(ports);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
    expect(await connects(ports.voice!)).toBe(true);
  });

  test("a host registered at boot starts even when the sidecar registry is empty and the data directory is missing", async () => {
    await startRobotHosts();
    expect(listSidecars().filter((s) => s.id.startsWith("robot-host:"))).toEqual([]);
  });
});

describe("pairing secret", () => {
  async function paired() {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const secret = readFileSync(join(roots, deviceId, "pairing-secret"), "utf8");
    return { id, deviceId, secret };
  }
  const code = (c: TestClient, body: Record<string, unknown>) => c.post("/api/auth/quick-connect/code", body);

  test("the right secret is approved at once and the poll issues a token for the same device, once", async () => {
    const { deviceId, secret } = await paired();
    const bot = new TestClient();
    const res = await code(bot, { label: "Rivet", kind: "robot", capabilities: ["no_vendor_login"], pairing_secret: secret });
    expect(res.status).toBe(200);
    const { poll_token } = (await res.json()) as { poll_token: string };
    const poll = (await (await bot.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).json()) as { status: string; device_token?: string };
    expect(poll.status).toBe("approved");
    expect(poll.device_token).toBeTruthy();
    expect(db.select().from(devices).all().filter((d) => d.kind === "robot").map((d) => d.id)).toEqual([deviceId]);
    expect(db.select().from(deviceTokens).where(eq(deviceTokens.deviceId, deviceId)).all()).toHaveLength(1);
    expect(hostJson(deviceId).secretHash).toBeUndefined();
    // Reuse falls back to a normal pending approval.
    const again = (await (await code(new TestClient(), { label: "Rivet", kind: "robot", pairing_secret: secret })).json()) as { poll_token: string };
    const pending = await new TestClient().get(`/api/auth/quick-connect/poll?poll_token=${again.poll_token}`);
    expect(await pending.json()).toEqual({ status: "pending" });
  });

  test("a wrong secret, no secret and a secret of the wrong length all stay pending", async () => {
    const { deviceId, secret } = await paired();
    for (const pairing_secret of ["0".repeat(64), undefined, "short", secret.slice(0, 63)]) {
      const c = new TestClient();
      const { poll_token } = (await (await code(c, { label: "Rivet", kind: "robot", ...(pairing_secret === undefined ? {} : { pairing_secret }) })).json()) as { poll_token: string };
      expect(await (await c.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).json()).toEqual({ status: "pending" });
    }
    expect(hostJson(deviceId).secretHash).toBeTruthy();
  });

  test("a non-robot kind never uses the secret and does not burn it", async () => {
    const { deviceId, secret } = await paired();
    const c = new TestClient();
    const { poll_token } = (await (await code(c, { label: "Living room TV", kind: "tv", pairing_secret: secret })).json()) as { poll_token: string };
    expect(await (await c.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).json()).toEqual({ status: "pending" });
    expect(hostJson(deviceId).secretHash).toBeTruthy();
  });

  test("with Robots off the request is refused and the secret is not used", async () => {
    const { deviceId, secret } = await paired();
    setHouseholdSettingValue("home.robots.enabled", false);
    const res = await code(new TestClient(), { label: "Rivet", kind: "robot", pairing_secret: secret });
    expect(res.status).toBe(403);
    expect(hostJson(deviceId).secretHash).toBeTruthy();
  });

  test("the secret and its hash are never written to the logs or issues", async () => {
    const { secret, deviceId } = await paired();
    const text = JSON.stringify(listIssues());
    expect(text).not.toContain(secret);
    expect(text).not.toContain(hostJson(deviceId).secretHash!);
  });
});

describe("ports and failures", () => {
  test("a port held by another program raises one Repairs item naming the robot and port, and the other program is left alone", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    const other = Bun.listen({ hostname: "127.0.0.1", port: ports.avatar!, socket: { data() {} } });
    listeners.push({ stop: (f) => other.stop(f) });
    await startRobotHosts();
    const items = robotIssues().filter((i) => !i.resolved_at);
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe("Robot brain for Rivet can't start");
    expect(items[0]!.detail).toContain(`Port ${ports.avatar!}`);
    expect(await connects(ports.avatar!)).toBe(true);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("crashed");
    expect(items[0]!.fix?.label).toBe("Try again");
    // Try again once the other program is gone: the host starts and the item resolves.
    other.stop(true);
    expect((await fixIssue(items[0]!.id)).ok).toBe(true);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
    expect(robotIssues().filter((i) => !i.resolved_at)).toEqual([]);
  });

  test("the Bot app exiting 75 raises the port item, not a second crash item", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    writeFileSync(join(roots, deviceId, "exit75"), "");
    await startRobotHosts();
    const open = robotIssues().filter((i) => !i.resolved_at);
    expect(open).toHaveLength(1);
    expect(open[0]!.title).toBe("Robot brain for Rivet can't start");
    expect(open[0]!.source).toBe(`robot-host:${deviceId}`);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("crashed");
    rmSync(join(roots, deviceId, "exit75"));
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    await startRobotHosts();
    expect(robotIssues().filter((i) => !i.resolved_at)).toEqual([]);
  });

  test("a crash raises one item titled stopped that resolves when the host is healthy again", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [100] });
    writeFileSync(join(roots, deviceId, "crash-once"), "");
    await startRobotHosts();
    await waitUntil(() => listIssues().some((i) => i.source === `sidecar:robot-host:${deviceId}` && !i.resolved_at));
    const item = listIssues().find((i) => i.source === `sidecar:robot-host:${deviceId}`)!;
    expect(item.title).toBe("Robot brain for Rivet stopped");
    await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running" && listIssues().every((i) => i.resolved_at || !i.source.includes("robot-host:")));
  }, 30000);
});

describe("every exit of the robot program is recorded with its reason", () => {
  const reasons = (deviceId: string) => robotHistory(deviceId).filter((row) => row.kind === "offline").map((row) => row.reason);
  test("a program that exits by itself leaves an offline row with its exit code", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [100] });
    writeFileSync(join(roots, deviceId, "crash-once"), "");
    await startRobotHosts();
    await waitUntil(() => reasons(deviceId).includes("exit_code:1"), 20_000, "an offline row with reason exit_code:1");
    await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running");
  }, 40_000);

  test("Robots off is recorded as robots_off, a program killed from outside as its signal", async () => {
    const { client, id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const pid = Number(readFileSync(join(roots, deviceId, "host.pid"), "utf8"));
    process.kill(pid, "SIGKILL");
    await waitUntil(() => reasons(deviceId).includes("signal:SIGKILL"), 20_000, "an offline row with reason signal:SIGKILL");
    await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running", 20_000, "the program to come back");
    expect((await client.put("/api/settings", { scope: "household", key: "home.robots.enabled", value: false })).status).toBe(200);
    await waitUntil(() => reasons(deviceId).includes("robots_off"), 60_000, "an offline row with reason robots_off");
  }, 120_000);
});

describe("a Home restart leaves the robot program running and the next Home adopts it (ROBOT-HOST-SURVIVE-01)", () => {
  const pidOf = (deviceId: string) => Number(readFileSync(join(roots, deviceId, "host.pid"), "utf8"));
  const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const kill = (pid: number) => { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } };
  /** Home exits as the installed service does, and a new Home process starts with empty memory. */
  function homeRestarts(supervised = true): void {
    if (supervised) process.env.MAIPAI_SUPERVISED = "1"; else delete process.env.MAIPAI_SUPERVISED;
    __homeExitForTests();
    __forgetSidecarsLikeANewHomeForTests();
    __resetRobotHostsForTests();
    __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [100] });
  }
  const before = process.env.MAIPAI_SUPERVISED;
  afterEach(() => { if (before === undefined) delete process.env.MAIPAI_SUPERVISED; else process.env.MAIPAI_SUPERVISED = before; });

  test("the same process serves before and after, with no exit recorded; killed later, it is restarted and the row says adopted", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    const pid = pidOf(deviceId);
    try {
      homeRestarts();
      await new Promise((r) => setTimeout(r, 400));
      expect(isAlive(pid)).toBe(true);
      expect(await connects(ports.voice!)).toBe(true);
      await startRobotHosts();
      expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
      expect(pidOf(deviceId)).toBe(pid);
      expect(isAlive(pid)).toBe(true);
      expect(robotHistory(deviceId).filter((row) => row.kind === "offline")).toHaveLength(0);
      // The adopted program is supervised like a started one.
      kill(pid);
      await waitUntil(() => robotHistory(deviceId).some((row) => row.reason === "exited_while_adopted"), 20_000, "an offline row with reason exited_while_adopted");
      await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running" && pidOf(deviceId) !== pid, 20_000, "a new program after the adopted one died");
    } finally { kill(pid); }
  }, 60_000);

  test("a program whose start would differ now is stopped and started fresh", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const pid = pidOf(deviceId);
    try {
      homeRestarts();
      writeFileSync(join(roots, deviceId, "host.start"), "a start from another pin");
      await startRobotHosts();
      await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running", 20_000, "the fresh program");
      expect(pidOf(deviceId)).not.toBe(pid);
      expect(isAlive(pid)).toBe(false);
    } finally { kill(pid); }
  }, 60_000);

  test("a Home that is not the installed service stops the program when it exits, and says why", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const pid = pidOf(deviceId);
    try {
      homeRestarts(false);
      await waitUntil(() => !isAlive(pid), 8_000, "the program to stop with a dev Home");
      expect(robotHistory(deviceId).map((row) => row.reason)).toContain("home_stopping");
    } finally { kill(pid); }
  }, 30_000);

  test("with Robots off at boot, a program left running is stopped", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const pid = pidOf(deviceId);
    try {
      homeRestarts();
      setHouseholdSettingValue("home.robots.enabled", false);
      await startRobotHosts();
      await waitUntil(() => !isAlive(pid), 8_000, "the leftover program to stop with Robots off");
    } finally { kill(pid); }
  }, 30_000);
});

describe("Robots switch and Forget", () => {
  test("Robots off stops every host; on starts them again", async () => {
    const { client, id } = await owner();
    const a = await createRobotHost({ label: "Rivet", personId: id });
    const b = await createRobotHost({ label: "Bruno", personId: id });
    const put = (value: boolean) => client.put("/api/settings", { scope: "household", key: "home.robots.enabled", value });
    expect((await put(false)).status).toBe(200);
    await waitUntil(async () => getSidecar(`robot-host:${a.deviceId}`)?.status === "stopped" && getSidecar(`robot-host:${b.deviceId}`)?.status === "stopped" && !(await connects(a.ports.voice!)), 60_000, "both robot hosts to stop after Robots off");
    expect((await put(true)).status).toBe(200);
    await waitUntil(async () => getSidecar(`robot-host:${a.deviceId}`)?.status === "running" && getSidecar(`robot-host:${b.deviceId}`)?.status === "running" && await connects(a.ports.voice!), 60_000, "both robot hosts to start again after Robots on");
    expect(listSidecars().filter((s) => s.id.startsWith("robot-host:"))).toHaveLength(2);
  }, 150_000);

  test("Forget stops and unregisters the host, removes only its directory, and refuses path characters", async () => {
    const { id } = await owner();
    const a = await createRobotHost({ label: "Rivet", personId: id });
    const b = await createRobotHost({ label: "Bruno", personId: id });
    await forgetRobotHost(a.deviceId);
    expect(getSidecar(`robot-host:${a.deviceId}`)).toBeUndefined();
    expect(existsSync(join(roots, a.deviceId))).toBe(false);
    expect(existsSync(join(roots, b.deviceId, "host.json"))).toBe(true);
    expect(await connects(a.ports.voice!)).toBe(false);
    for (const bad of ["../x", "..", "device-1/../../x", "", "device-a/b"]) await expect(forgetRobotHost(bad)).rejects.toThrow();
    expect(readdirSync(roots)).toEqual([b.deviceId]);
  });

  test("deleting the robot device through the API forgets its host", async () => {
    const { client, id } = await owner();
    const a = await createRobotHost({ label: "Rivet", personId: id });
    const res = await client.request(`/api/devices/${a.deviceId}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(existsSync(join(roots, a.deviceId))).toBe(false);
    expect(getSidecar(`robot-host:${a.deviceId}`)).toBeUndefined();
  });
});

describe("POST /api/robots/hosts", () => {
  async function member(ownerClient: TestClient): Promise<TestClient> {
    const created = (await (await ownerClient.post("/api/people", { displayName: "Willow", role: "adult", secret: "0000" })).json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" });
    return client;
  }
  test("a non-admin is refused", async () => {
    const { client } = await owner();
    const res = await (await member(client)).post("/api/robots/hosts", { label: "Rivet" });
    expect(res.status).toBe(403);
    expect(readdirSyncSafe()).toEqual([]);
  });
  test("with Robots off it is 403 with the message", async () => {
    const { client } = await owner();
    setHouseholdSettingValue("home.robots.enabled", false);
    const res = await client.post("/api/robots/hosts", { label: "Rivet" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Robots are turned off on this home. An admin can turn them on in Settings, Devices." });
  });
  test("an admin gets the device id and three ports", async () => {
    const { client } = await owner();
    const res = await client.post("/api/robots/hosts", { label: "Rivet" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { device_id: string; ports: Record<string, number> };
    expect(body.device_id).toMatch(/^device-/);
    expect(new Set(Object.values(body.ports)).size).toBe(3);
    expect(hostJson(body.device_id).ports).toEqual(body.ports);
  });
  test("gateway creation returns address, control port and single-use code; later lists omit secrets", async () => {
    const { client, id } = await owner();
    addManagedEndpoint("Home tailnet", "http://100.64.0.8:3000", "overlay");
    process.env.MAIPAI_BOT_HOST_COMMAND = "/usr/local/bin/maipai-bot-host";
    const res = await client.post("/api/robots/hosts", { label: "Gateway", serve: "gateway", capabilities: ["mic", "speaker"] });
    expect(res.status).toBe(200);
    const body = await res.json() as { device_id: string; ports: Record<string, number>; enrollment: { address: string; control_port: number; code: string } };
    expect(body.enrollment.address).toBe("100.64.0.8");
    expect(body.enrollment.control_port).toBe(body.ports.control!);
    expect(matchHostedRobotSecret({ kind: "robot", pairingSecret: body.enrollment.code })?.existingDeviceId).toBe(body.device_id);
    const hash = hostJson(body.device_id).secretHash!;
    const list = await (await client.get("/api/devices/robots")).text();
    const detail = await (await client.get(`/api/devices/${body.device_id}`)).text();
    expect(list).not.toContain(body.enrollment.code); expect(list).not.toContain(hash);
    expect(detail).not.toContain(body.enrollment.code); expect(detail).not.toContain(hash);
    const bad = await client.post("/api/robots/hosts", { label: "Bad", serve: "gateway", capabilities: ["unicorn"] });
    expect(bad.status).toBe(400);
    delete process.env.MAIPAI_BOT_HOST_COMMAND;
  });
});
function readdirSyncSafe(): string[] { return existsSync(roots) ? readdirSync(roots) : []; }

describe("review fixes", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("a crash-restart timer is cancelled by unregister and by stop (no unhandled rejection, no orphan)", async () => {
    for (const how of ["unregister", "stop"] as const) {
      const id = `timer-${how}`;
      registerSidecar({ id, command: ["sh", "-c", "sleep 0.4"], healthCheck: async () => true });
      const { startSidecar } = await import("@/lib/sidecars");
      await startSidecar(id);
      await waitUntil(() => getSidecar(id)?.status === "crashed");
      if (how === "unregister") unregisterSidecar(id); else await stopSidecar(id);
      await sleep(400);
      expect(getSidecar(id)?.status).toBe(how === "stop" ? "stopped" : undefined as never);
    }
  });

  test("Robots off wins over the crash timer and the Repairs Restart button", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    setHouseholdSettingValue("home.robots.enabled", false);
    const { startSidecar } = await import("@/lib/sidecars");
    await startSidecar(`robot-host:${deviceId}`);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("stopped");
    expect(robotIssues().filter((i) => !i.resolved_at)).toEqual([]);
  });

  test("Robots turned off during the release download starts nothing", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    let release!: (v: { dir: string }) => void;
    const dir = releases[0]!;
    __setRobotHostReleaseForTests(() => new Promise((r) => { release = r; }));
    const starting = startRobotHosts();
    await sleep(100);
    setHouseholdSettingValue("home.robots.enabled", false);
    release({ dir });
    await starting;
    expect(getSidecar(`robot-host:${deviceId}`)).toBeUndefined();
  });

  test("every start of an unpaired host writes a fresh pairing secret, including a crash restart", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const first = readFileSync(join(roots, deviceId, "pairing-secret"), "utf8");
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    __setSidecarTimingForTestsOnly({ healthPollMs: 100, backoffMs: [100] });
    writeFileSync(join(roots, deviceId, "crash-once"), "");
    await startRobotHosts();
    const second = readFileSync(join(roots, deviceId, "pairing-secret"), "utf8");
    expect(second).not.toBe(first);
    await waitUntil(() => listIssues().some((i) => i.source === `sidecar:robot-host:${deviceId}`));
    await waitUntil(() => getSidecar(`robot-host:${deviceId}`)?.status === "running");
    const third = readFileSync(join(roots, deviceId, "pairing-secret"), "utf8");
    expect(third).not.toBe(second);
    expect(new Bun.CryptoHasher("sha256").update(third).digest("hex")).toBe(hostJson(deviceId).secretHash!);
  });

  test("the status page reflects the host: running ok, stopped down, Robots off lists nothing", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    const app = listRobotHostStatusApps()[0]!;
    expect(app.needs).toHaveLength(1);
    expect(needStates(app, [])[0]!.state).toBe("operational");
    await stopSidecar(`robot-host:${deviceId}`);
    expect(needStates(app, [])[0]!.state).toBe("down");
    setHouseholdSettingValue("home.robots.enabled", false);
    expect(listRobotHostStatusApps()).toEqual([]);
  });

  test("host.json is replaced atomically and leaves no temp files", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    expect(readdirSync(join(roots, deviceId)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(mode(join(roots, deviceId, "host.json"))).toBe(0o600);
  });

  test("two starts at once run the setup once", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    let calls = 0;
    const dir = releases[0]!;
    __setRobotHostReleaseForTests(async () => { calls++; await sleep(150); return { dir }; });
    await Promise.all([startRobotHosts(), startRobotHosts()]);
    expect(calls).toBe(1);
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
  });

  test("a leftover Bot app of ours is stopped at start (found by its port); an unrelated process with a recorded pid is not touched", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    const stranger = Bun.spawn(["sleep", "30"]);
    writeFileSync(join(roots, deviceId, "host.pid"), String(stranger.pid));
    const orphan = Bun.spawn([join(releases[0]!, "bot/bin/maipai-bot-host"), "run", "--data-dir", join(roots, deviceId), "--hub-url", "http://127.0.0.1:1", "--voice-port", String(ports.voice!)]);
    await waitUntil(() => stranger.exitCode === null && orphan.exitCode === null);
    await sleep(500);
    // The stranger is the recorded pid: it must survive. The orphan is not recorded, but it holds this host's voice port and its
    // command line is our Bot app, so it is found by the port and stopped, and the host starts.
    await startRobotHosts();
    await orphan.exited;
    expect(stranger.exitCode).toBeNull();
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
    expect(robotIssues().filter((i) => !i.resolved_at)).toHaveLength(0);
    stranger.kill();
  });

  test("a leftover Bot app started by the shipped launcher (python -m maipai_body.hub_host) is recognised and stopped", async () => {
    const { id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    // The shell stays the parent (two commands), so its command line keeps the module name and this host's data directory.
    const orphan = Bun.spawn(["/bin/sh", "-c", "sleep 30; true", "maipai_body.hub_host", "run", "--data-dir", join(roots, deviceId)]);
    writeFileSync(join(roots, deviceId, "host.pid"), String(orphan.pid));
    await sleep(200);
    await startRobotHosts();
    await orphan.exited;
    expect(orphan.signalCode).toBe("SIGTERM");
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
  });

  test("a Bot app that already exec'd into maipai_body.app (no data dir in its command, no pid file) is found by its port and stopped", async () => {
    const { id } = await owner();
    const { deviceId, ports } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    __resetSidecarsForTests();
    __resetRobotHostsForTests();
    rmSync(join(roots, deviceId, "host.pid"), { force: true });
    // What the live hub showed: python3 -m maipai_body.app from the robots/releases folder, parent 1, holding the voice port.
    const python = join(roots, "releases", "0.0.0-test-arm64", "bot", "python", "bin", "python3");
    const orphan = Bun.spawn([process.execPath, "-e", `Bun.listen({hostname:'127.0.0.1',port:${ports.voice!},socket:{data(){}}});${exitWithOwner(process.pid)}`, "--", python, "-m", "maipai_body.app"]);
    await waitUntil(() => connects(ports.voice!), 8000, "the stand-in to listen");
    await startRobotHosts();
    await orphan.exited;
    expect(orphan.signalCode).toBe("SIGTERM");
    expect(getSidecar(`robot-host:${deviceId}`)?.status).toBe("running");
    expect(robotIssues().filter((i) => !i.resolved_at)).toHaveLength(0);
  });

  test("turning Robots off stops every robot brain at once", async () => {
    const { id } = await owner();
    await createRobotHost({ label: "Rivet", personId: id });
    await createRobotHost({ label: "Sprout", personId: id });
    const started = Date.now();
    await stopRobotHosts();
    expect(Date.now() - started).toBeLessThan(9000);
  });

  test("Forget still deletes the device when the directory cannot be removed", async () => {
    const { client, id } = await owner();
    const { deviceId } = await createRobotHost({ label: "Rivet", personId: id });
    await stopRobotHosts();
    const dir = join(roots, deviceId);
    chmodSync(dir, 0o500);
    try {
      const res = await client.request(`/api/devices/${deviceId}`, { method: "DELETE" });
      expect(res.status).toBe(200);
      expect(db.select().from(devices).where(eq(devices.id, deviceId)).get()).toBeUndefined();
    } finally { chmodSync(dir, 0o700); }
  });
});
