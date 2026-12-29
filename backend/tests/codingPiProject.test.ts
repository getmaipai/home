// The hub coding agent gets the project's own instruction file (capped, as project text) and, when tests fail after its edits, their output for at most two more rounds.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPiAgent, PROJECT_FILE_CAP } from "@/lib/codingPi";
import { codingWorkspace } from "@/lib/codingShare";
import { createCodingSession } from "@/lib/codingSessions";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, startRig, isVersionCheck, versionReply } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const line = (v: unknown) => JSON.stringify(v) + "\n";
const wrote = line({ type: "tool_execution_end", toolName: "write", args: { path: "a.ts" }, result: {} });
const said = line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "done" } });

async function turn(files: Record<string, string>, opts: { testExits?: number[]; agent?: string[]; later?: string[]; mode?: string; link?: [string, string] } = {}) {
  rig = startRig();
  const who = owner();
  const session = createCodingSession(who, input({ mode: opts.mode ?? "ask" }) as never);
  const workspace = codingWorkspace(who.id, session.id);
  mkdirSync(workspace, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(workspace, name), body);
  if (opts.link) symlinkSync(opts.link[1], join(workspace, opts.link[0]));
  const rounds: ExecInput[] = []; const exits = [...(opts.testExits ?? [])]; let tests = 0;
  const sandbox: ExecSandbox = {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }),
    exec: (i) => (async function* (): AsyncIterable<ExecChunk> {
      if (isVersionCheck(i)) { yield* versionReply(); return; }
      if (i.argv[0] === "bun") { tests++; yield { stream: "stdout", text: "1 pass\n2 fail: thermostat\n" }; yield { exit: exits.shift() ?? 0 }; return; }
      rounds.push(i);
      for (const text of (rounds.length > 1 ? opts.later : undefined) ?? opts.agent ?? [wrote, said]) yield { stream: "stdout", text };
      yield { exit: 0 };
    })(),
  };
  const agent = createPiAgent({ sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
  const emitted: { kind: string; exit_code?: number }[] = [];
  const result = await agent.runTurn({ sessionId: session.id, turnId: "turn", tier: "standard", message: "do it", signal: new AbortController().signal, host: { emit: (e) => emitted.push(e as never), permit: async () => "allow" } });
  return { rounds, emitted, result, tests, system: rounds[0]!.env!.MAIPAI_SYSTEM_PROMPT! };
}
const PKG = { "package.json": JSON.stringify({ scripts: { test: "bun test" } }) };

describe("the project's instruction file", () => {
  test("AGENTS.md is given as project text, not as Home's rules", async () => {
    const { system } = await turn({ "AGENTS.md": "Use tabs.", "CLAUDE.md": "Use spaces." });
    expect(system).toContain("Use tabs.");
    expect(system).not.toContain("Use spaces.");
    expect(system).toMatch(/project's own file AGENTS\.md/);
    expect(system).toMatch(/not Home's rules/);
  });
  test("CLAUDE.md is used when there is no AGENTS.md", async () => {
    expect((await turn({ "CLAUDE.md": "Use spaces." })).system).toContain("Use spaces.");
  });
  test("a long file is cut at the cap and says so, and the prompt still fits an environment variable", async () => {
    const { system } = await turn({ "AGENTS.md": "x".repeat(100_000) });
    expect(system).toContain("x".repeat(PROJECT_FILE_CAP));
    expect(system).not.toContain("x".repeat(PROJECT_FILE_CAP + 1));
    expect(system).toMatch(/cut/);
    expect(system.length).toBeLessThan(20_000);
  });
  test("a link out of the workspace is not followed", async () => {
    const { system } = await turn({}, { link: ["AGENTS.md", "/etc/hosts"] });
    expect(system).not.toContain("localhost\t");
    expect(system).not.toContain("project's own file");
  });
});

describe("failing tests are fed back", () => {
  test("twice at most, with the output", async () => {
    const run = await turn(PKG, { testExits: [1, 1, 1, 1] });
    expect(run.rounds).toHaveLength(3);
    expect(run.tests).toBe(3);
    expect(run.rounds[1]!.argv.at(-1)).toContain("2 fail: thermostat");
    expect(run.rounds[1]!.env!.PI_CONTINUE).toBe("--continue");
    expect(run.emitted.filter((e) => e.kind === "command").map((e) => e.exit_code)).toEqual([1, 1, 1]);
    expect(run.result.tests?.exit).toBe(1);
  });
  test("passing tests end the turn and are reported once", async () => {
    const run = await turn(PKG, { testExits: [1, 0] });
    expect(run.rounds).toHaveLength(2);
    expect(run.result.tests?.exit).toBe(0);
  });
  test("an old failing result is dropped once a later round writes or runs something that was not tested", async () => {
    const asks = line({ type: "tool_execution_end", toolName: "ask_person", args: { question: "Which?", options: ["A", "B"] }, result: { details: { maipaiCodingEvent: { tool: "ask_person" } } } });
    for (const did of [wrote, line({ type: "tool_execution_end", toolName: "bash", args: { command: "make" }, result: { details: { exitCode: 0 } } })]) {
      const run = await turn(PKG, { testExits: [1], later: [did, asks] });
      expect(run.tests).toBe(1);
      expect(run.result.tests).toBeUndefined();
      rig.restore();
    }
  });
  test("no edit, plan mode, or a question to the person: no test run and no follow-up", async () => {
    for (const opts of [{ agent: [said] }, { mode: "plan" }, { agent: [wrote, line({ type: "tool_execution_end", toolName: "ask_person", args: { question: "Which?", options: ["A", "B"] }, result: { details: { maipaiCodingEvent: { tool: "ask_person" } } } })] }]) {
      const run = await turn(PKG, { ...opts, testExits: [1] });
      expect(run.tests).toBe(0);
      expect(run.rounds).toHaveLength(1);
      rig.restore();
    }
  });
});
