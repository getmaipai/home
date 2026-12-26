// R18, the local coder on a fresh hub: an empty data folder, nothing preinstalled.
//   Who installs what (stated exactly, from the code):
//   - the engine, the coding model and its draft: the Stack, through the pieces Home lists and installs (lib/stackCodingPieces.ts, one install per piece).
//   - the sandbox image with Pi and the code agent's extensions at /opt/maipai-code: the Stack builds it by itself ("The engine builds it by itself", lib/codeReady.ts).
//     Home never installs Pi on the hub and never asks the Stack which Pi version the image holds. That is gap G1 below (test.failing).
//   - Pi on a paired computer: `maipai-helper install-agent` with a signed release (helper/tests/local_fresh.test.ts). No release signed by a built-in key exists yet.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import type { EngineInfo, RoleInfo } from "@/lib/stack/types";
import { codeReady, type CodeReadyDeps, type RuntimeReading } from "@/lib/codeReady";
import { readinessFrom, readinessLineFor } from "@/lib/codingReadiness";
import { CODE_AGENT_MANIFEST } from "@/lib/codingPi";
import { __setCodingStackForTests, installCodingPiece, listCodingPieces, type CodingStack } from "@/lib/stackCodingPieces";
import { StackComponentError, type StackComponent } from "@/lib/stackComponents";
import { resetDb } from "../reset-db";

const MODEL = "coding-model-a";
const engine = (over: Partial<EngineInfo>): EngineInfo => ({ id: "splash-1", name: "splash", label: "Splash", platform: "darwin", arch: "arm64", verified: true, installed: false, matchesThisMachine: true, running: null, currentTag: null, ...over } as EngineInfo);
const codingRole = (state: string): RoleInfo => ({ id: "coding", coding: { state, engine: "splash", engine_requested: "auto", engine_reason: null } } as never);
const component = (state: string): StackComponent => ({ id: MODEL, label: "Coding model: Qwen3.8 27B", summary: "The model that writes code.", group: "chat", kind: "model", state, size_bytes: state === "installed" ? 20_300_000_000 : null, download_bytes: 20_300_000_000, full_bytes: 20_300_000_000,
  plan_need: "recommended", requirement: "optional", requirement_reason: null, last_used_at: null, used_by: ["Coding"], depends_on: [], job: null, percent: null, failure: null, can_install: state !== "installed", install_block: state === "installed" ? "It is already installed." : null, can_uninstall: state === "installed", uninstall_block: null } as unknown as StackComponent);

/** The Stack as seen on a brand new computer, then after the install steps ran. */
let installed = false; let calls: string[] = [];
const stack: CodingStack = {
  roles: async () => [codingRole(installed ? "installed" : "not_installed")],
  engines: async () => [engine({ installed, currentTag: installed ? "1.3.2" : null })],
  models: async () => (installed ? [{ id: MODEL, state: "installed", sizeBytes: 16_464_440_224 }] : []),
  catalog: async () => [{ id: MODEL, role: "coding", download: { approx_bytes: 16_464_440_224 } }],
  jobs: async () => [],
  components: async () => [component(installed ? "installed" : "notInstalled")],
  tier: async () => "p64",
  installEngine: async (name) => { calls.push(`install-engine:${name}`); installed = true; return { job: "job-1" }; },
  removeEngineBuild: async () => { throw new StackComponentError(409, "refused", "no"); },
  installComponent: async (id) => { calls.push(`install-component:${id}`); installed = true; return { job: "job-2" }; },
  uninstallComponent: async () => { throw new StackComponentError(409, "refused", "no"); },
} as CodingStack;

beforeEach(() => { resetDb(); installed = false; calls = []; __setCodingStackForTests(stack); });
afterEach(() => __setCodingStackForTests(null));

/** Every dependency of the ready check, set for a hub that was just installed: Coding on, folder fine, and the Stack's answers follow `installed`. */
async function freshDeps(over: Partial<CodeReadyDeps> = {}, agentVersion?: string): Promise<CodeReadyDeps> {
  const pieces = await listCodingPieces();
  const runtime: RuntimeReading = { kind: "ok", container_system: "running", image: "maipai-code", image_built: installed, network: true, detail: "", ...(agentVersion ? { agent_version: agentVersion } : {}) } as RuntimeReading;
  return {
    setting: (key) => (key === "coding.enabled" ? true : undefined), paused: () => false,
    pieces: async () => ({ stack: pieces.stack, missing: pieces.missing }), cannotFit: async () => null,
    runtime: async () => runtime, execRoutes: async () => "present", gatewayProblem: () => null,
    workspaceRoot: () => "/srv/maipai/coding", stackCodingFolder: () => "/srv/maipai/coding", folderWritable: () => true,
    slotOn: () => false, sandboxUrl: () => "http://192.0.2.1:3100/code/v1", port: () => 3000, replayServes: () => false, ...over,
  };
}

describe("R18a: an empty hub says what is missing, how to fix it, and is ready after the install step", () => {
  test("before: the local agent's pieces are reported as not there, in plain words with the next step, and each piece offers its install", async () => {
    const pieces = await listCodingPieces();
    expect(pieces.stack).toBe("ok");
    expect(pieces.missing).toBeTruthy(); expect(pieces.missing).not.toMatch(/\u2014|\/Users|\/opt|undefined|null/);
    const first = pieces.pieces.find((p) => p.id === "engine")!;
    expect(first.state).toBe("notInstalled"); expect(first.can_install).toBe(true); expect(first.install_block).toBeNull();
    const ready = await codeReady(await freshDeps());
    expect(ready.ready).toBe(false);
    expect(ready.first_missing).toMatchObject({ id: "model" });
    const readiness = readinessFrom(ready, { availability: "ready" });
    expect(readiness.sentence).toStartWith("Code is not ready. "); expect(readinessLineFor(readiness, true)).toBe(readiness.sentence!);
    expect(readinessLineFor(readiness, false)).toContain("Ask an admin"); // anyone who cannot fix it is told who can
    const sandboxItem = ready.items.find((item) => item.id === "sandbox")!;
    expect(sandboxItem.ok).toBe(false); expect(sandboxItem.say).toContain("builds it by itself"); // the agent's image is the Stack's to build, and the line says to wait
  });

  test("after: the install step Home runs makes the same check ready, with nothing else done by hand", async () => {
    await installCodingPiece("engine");
    expect(calls).toEqual(["install-engine:splash"]);
    const after = await listCodingPieces();
    expect(after.missing).toBeNull();
    const ready = await codeReady(await freshDeps());
    expect(ready.ready).toBe(true); expect(ready.first_missing).toBeNull();
    expect(readinessFrom(ready, { availability: "ready" })).toMatchObject({ ready: true, reason: "ready", sentence: null });
  });
});

describe("R18b: the pinned Pi version", () => {
  test("the version Home carries is the one pinned in the agent package's own dependency, 1.6.0 today, so a change is one edit in one place", () => {
    const pkgPath = createRequire(import.meta.url).resolve("@maipai/code-agent/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies: Record<string, string> };
    expect(CODE_AGENT_MANIFEST.pi).toBe(pkg.dependencies["@earendil-works/pi-coding-agent"]!);
    expect(CODE_AGENT_MANIFEST.pi).toMatch(/^\d+\.\d+\.\d+$/);
    expect(dirname(pkgPath)).toBeTruthy(); void join;
  });

  // G1: Home does not learn which Pi the sandbox image holds, so an image built with another Pi is not detected before a turn fails with "agent_exit".
  // This test states the contract Home should meet; it passes (as a failing test) until the Stack reports `agent_version` and Home compares it.
  test.failing("G1: a sandbox image whose Pi version differs from the pinned one makes the ready check say so, in plain words, with the step", async () => {
    installed = true;
    const ready = await codeReady(await freshDeps({}, "1.5.0"));
    expect(ready.ready).toBe(false);
    expect(ready.first_missing?.say).toContain("1.6.0");
  });
  test("a Stack that does not report a version changes nothing (today's behavior, kept when the fix lands)", async () => {
    installed = true;
    expect((await codeReady(await freshDeps())).ready).toBe(true);
  });
});

describe("R18c: nothing on the launch path depends on a file that exists only on a developer machine", () => {
  const here = join(import.meta.dir, "../..");
  const files = ["src/lib/codingPi.ts", "src/lib/codingPiLaunch.ts", "src/lib/codingSandbox.ts", "src/lib/codingAgentDefaults.ts", "src/lib/codingComputerAgent.ts", "src/lib/codingRuntime.ts", "src/lib/codingSandboxListener.ts", "src/lib/codingGatewayAddress.ts", "src/lib/codingShare.ts", "src/lib/codeReady.ts",
    "../helper/src/helper.ts", "../helper/src/sandbox.ts", "../helper/src/linux.ts", "../helper/src/agent.ts", "../helper/src/update.ts", "../helper/src/folders.ts"];
  /** Every absolute path under /Users or /opt in these files, with who creates it. A new one fails this test until it is listed here with its creator. */
  const CREATED_BY: Record<string, string> = {
    "/opt/maipai-code": "the Stack's sandbox image: it holds Pi and the code agent's extensions inside the machine (not on the hub's own disk)",
    "/opt/homebrew": "Homebrew on the paired Mac, read-only in the helper's sandbox profile and a late entry on its PATH; absent means those tools are simply not offered",
  };
  test("only the two known locations appear, none under /Users, and each has a named creator", () => {
    const found = new Map<string, string[]>();
    for (const file of files) {
      const text = readFileSync(join(here, file), "utf8");
      for (const m of text.matchAll(/\/(?:Users|opt)\/[A-Za-z0-9_.-]+/g)) found.set(m[0], [...(found.get(m[0]) ?? []), file]);
    }
    expect([...found.keys()].filter((p) => p.startsWith("/Users/"))).toEqual([]);
    expect([...found.keys()].sort()).toEqual(Object.keys(CREATED_BY).sort());
    for (const creator of Object.values(CREATED_BY)) expect(creator.length).toBeGreaterThan(20);
  });
});
