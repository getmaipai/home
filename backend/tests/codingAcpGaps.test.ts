// Gaps found by driving the real Claude Code and Codex adapters through Home's ACP agent (recorded shapes, replayed by the stub adapter).
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAcpAgent } from "@/lib/codingAcp";
import type { CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";

const STUB = join(import.meta.dir, "fixtures", "acp-stub.mjs");
function setup(message: string, over: Partial<Parameters<typeof createAcpAgent>[0]> = {}, args: string[] = [], answers: ("allow" | "deny")[] = ["allow"], immediate = false) {
  const streamed: CodingStreamEvent[] = []; const emitted: any[] = []; const asked: PermissionRequest[] = [];
  const host: CodingHost = { emit: (e) => { emitted.push(e); }, stream: (e) => streamed.push(e), permit: async (r) => { asked.push(r); if (!immediate) await new Promise((res) => setTimeout(res, 15)); return answers.shift() ?? "allow"; } };
  const agent = createAcpAgent({ worker: "claude-code", launch: () => ({ cmd: process.execPath, args: [STUB, ...args] }), workspaceOf: () => mkdtempSync(join(tmpdir(), "gap-ws-")), personOf: () => "p1", mayUseOutside: () => true, store: { get: () => null, set: () => undefined }, ...over });
  const run = () => agent.runTurn({ sessionId: "csess-gapaaa", turnId: "t1", tier: "standard", message, signal: new AbortController().signal, host });
  return { run, streamed, emitted, asked };
}

describe("G1: a diff on an earlier update is reported when the call completes", () => {
  test("file_write fires at completion with the path, and the tool end says what changed", async () => {
    const t = setup("claudewrite"); await t.run();
    expect(t.emitted.filter((e) => e.kind === "file_write").map((e) => e.path)).toEqual(["/ws/out.txt"]);
    expect(String(t.streamed.find((e) => e.kind === "tool_end")!.detail.output)).toContain("(+1 -0)");
  }, 30_000);
});
describe("G2: an async helper stays open until the prompt answers", () => {
  test("no helper_end from the launch note, the later call is nested, and the helper closes once at the end", async () => {
    const t = setup("asyncagent"); await t.run();
    const kinds = t.streamed.map((e) => e.kind);
    expect(kinds.filter((k) => k === "helper_start").length).toBe(1);
    const end = t.streamed.filter((e) => e.kind === "helper_end");
    expect(end.length).toBe(1); expect(end[0]!.detail).toEqual({ helper_id: "a1", status: "done" });
    expect(JSON.stringify(end)).not.toContain("launched");
    expect(t.streamed.find((e) => e.kind === "tool_start")!.detail.helper_id).toBe("a1");
    expect(kinds.lastIndexOf("helper_end")).toBeGreaterThan(kinds.indexOf("tool_start"));
  }, 30_000);
});
describe("G3: a quiet turn is a lost network", () => {
  test("no update and no open ask for the quiet time cancels the turn as outside_network", async () => {
    const t = setup("hang", { quietMs: 300 });
    await expect(t.run()).rejects.toMatchObject({ reason: "outside_network" });
  }, 30_000);
});
describe("G4 and G6: model option and adapter version", () => {
  test("a version other than the pin stops the turn before a session starts", async () => {
    const t = setup("plain", {}, ["--version=0.0.1"]);
    await expect(t.run()).rejects.toMatchObject({ reason: "outside_version" });
  }, 30_000);
  test("the pinned version runs", async () => { await setup("plain", {}, ["--version=0.119.2"]).run(); }, 30_000);
});
describe("ask details come from the earlier tool call of the same id", () => {
  test("the card names the MCP tool, and allow for this session is a command allowance with a real detail", async () => {
    const t = setup("mcpping"); await t.run();
    expect(t.asked[0]).toMatchObject({ effect: "command", detail: { command: "home: home_ping" } });
    expect(String(t.streamed.find((e) => e.kind === "approval_ask")!.detail.what)).toContain("home_ping");
  }, 30_000);
});

describe("the card shows only when the brake holds", () => {
  test("an ask the brake answers at once (an allowance for this session) streams no approval_ask", async () => {
    const t = setup("mcpping", {}, [], ["allow"], true); await t.run();
    expect(t.asked.length).toBe(1);
    expect(t.streamed.some((e) => e.kind === "approval_ask")).toBe(false);
  }, 30_000);
});
describe("a tool call that runs silently is not a lost network", () => {
  test("with a tool call in progress the quiet limit is the long one: the turn is not cancelled at the short limit", async () => {
    const t = setup("slowtool", { quietMs: 200, quietToolMs: 5_000 });
    await t.run();
    expect(t.streamed.some((e) => e.kind === "tool_end")).toBe(true);
  }, 30_000);
});

describe("G17: a failed turn closes its open steps", () => {
  test("a sign-in that runs out mid-turn fails outside_login and the running tool step gets its tool_end", async () => {
    const t = setup("expiredmid");
    await expect(t.run()).rejects.toMatchObject({ reason: "outside_login" });
    expect(t.streamed.filter((e) => e.kind === "tool_start").length).toBe(1);
    expect(t.streamed.filter((e) => e.kind === "tool_end").map((e) => e.detail)).toEqual([{ tool_call_id: "e1", status: "error" }]);
  }, 30_000);
});

describe("a sign-in that ran out drops the cached login", () => {
  test("onLoginLost is called with the person on outside_login", async () => {
    const lost: string[] = [];
    const t = setup("auth", { onLoginLost: (p) => lost.push(p) });
    await expect(t.run()).rejects.toMatchObject({ reason: "outside_login" });
    expect(lost).toEqual(["p1"]);
  }, 30_000);
});
