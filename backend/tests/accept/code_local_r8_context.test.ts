// R8: the context meter from Pi's own usage, and compaction with Pi's own compaction as an ordinary queued round.
import { isVersionCheck, versionReply } from "../codingRig";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mapPiEvent, createPiAgent, piCommand } from "@/lib/codingPi";
import { listCodingMessages } from "@/lib/codingTranscript";
import { turnFinished } from "@/lib/codingTurns";
import { __resetCodingWindowCacheForTests } from "@/lib/codingContext";
import { __resetLocalContextForTests } from "@/lib/codingLocalContext";
import { queueLocalCompaction, withLocalCompact } from "@/lib/codingLocalCompact";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { isPiRound, line, localRig, said, until, usageLine } from "./codeLocalRig";

let rig: Awaited<ReturnType<typeof localRig>> | undefined;
afterEach(() => { __setStackClientForTests(null); __resetCodingWindowCacheForTests(); __resetLocalContextForTests(); rig?.restore(); rig = undefined; });
const stackWindow = (n: number) => { __resetCodingWindowCacheForTests(); /* another test file in the same run may have filled the one-minute cache */ __setStackClientForTests({ roles: async () => ({ roles: [{ id: "coding", label: "Coding assistant", context_length: n, model: null }] }) } as unknown as StackClient); };
const context = async (r: NonNullable<typeof rig>, id: string) => (await r.client.get(`/api/code/sessions/${id}/context`).then((x) => x.json())) as { used_tokens: number; window_tokens: number | null; source: string };
const texts = (r: NonNullable<typeof rig>, id: string) => listCodingMessages(r.owner.id, id).flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");

describe("R8 the context meter", () => {
  test("Pi's usage lines map to tokens, and the meter is the latest message's context with the Stack's window", async () => {
    expect(mapPiEvent(JSON.parse(usageLine(1200, 80))).tokens).toEqual({ input: 1200, output: 80 });
    stackWindow(32768);
    rig = await localRig(() => [usageLine(1000, 50), said("working"), usageLine(1400, 60), said(" done")]);
    const id = await rig.create("ask");
    await turnFinished((await rig.say(id, "go")).body.turn_id!);
    // Two steps in one turn: each step's prompt already holds the one before, so the context is the last step, not the sum of both.
    expect(await context(rig, id)).toMatchObject({ used_tokens: 1460, window_tokens: 32768, source: "engine" });
  });
});

describe("R8 compaction", () => {
  const compacted = (round: { message: string }) => round.message === "/maipai-compact"
    ? [line({ type: "compaction_start", reason: "manual" }), line({ type: "compaction_end", reason: "manual", result: { summary: "s", firstKeptEntryId: "e1", tokensBefore: 30000, estimatedTokensAfter: 4200 }, aborted: false, willRetry: false })]
    : [usageLine(30000, 100), said("ok")];
  async function longThread(r: NonNullable<typeof rig>) {
    const id = await r.create("ask");
    for (let i = 0; i < 5; i++) await turnFinished((await r.say(id, `step ${i}`)).body.turn_id!);
    return id;
  }
  test("POST /compact queues an ordinary Pi round that compacts, tells the person and lowers the meter", async () => {
    stackWindow(32768);
    rig = await localRig((round) => compacted(round));
    const id = await longThread(rig);
    expect((await context(rig, id)).used_tokens).toBe(30100);
    const before = rig.rounds.length;
    const res = await rig.client.post(`/api/code/sessions/${id}/compact`, {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { message: string }).message).toMatch(/compacting/i);
    await until(() => rig!.rounds.length > before && texts(rig!, id).includes("Compacted"), "the compaction round");
    const round = rig.rounds.at(-1)!;
    expect(round.message).toBe("/maipai-compact");
    expect(round.env.MAIPAI_CODING_TIER).toBe("standard");
    expect(JSON.parse(round.env.MAIPAI_APPROVAL!).mode).toBe("ask");
    await until(async () => (await context(rig!, id)).used_tokens === 4200, "the lowered meter");
  });
  test("the launch script writes and loads the compact extension and keeps every other flag", () => {
    const base = piCommand("hi", false, ["read"])[2]!;
    const script = withLocalCompact(base);
    expect(script).toContain("registerCommand(\"maipai-compact\"");
    expect(script).toContain('exec pi --mode json -e "$PI_CODING_AGENT_DIR/extensions/local-compact.mjs" --no-extensions');
    expect(script.replace(/cat > "\$PI_CODING_AGENT_DIR\/extensions\/local-compact[\s\S]*?MAIPAI_PI_LOCAL_EOF\n/, "").replace(' -e "$PI_CODING_AGENT_DIR/extensions/local-compact.mjs"', "")).toBe(base);
    expect(withLocalCompact(base, false)).toBe(base);
  });
  test("a paired computer's helper cannot run the extension, so it still says it cannot compact", () => {
    const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } as unknown as ExecSandbox;
    const hub = createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
    const paired = createPiAgent({ exec: async function* () { yield { exit: 0 }; }, gatewayUrl: () => "http://192.0.2.1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
    const asked: string[] = [];
    expect(queueLocalCompaction(hub, (m) => asked.push(m))).not.toBeNull();
    expect(queueLocalCompaction(paired, (m) => asked.push(m))).toBeNull();
    expect(asked).toEqual(["/compact"]);
  });
  test("a compaction that fails or has nothing to do says so plainly", async () => {
    rig = await localRig((round) => round.message === "/maipai-compact" ? [line({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false, errorMessage: "Nothing to compact (session too small)" })] : [said("ok")]);
    const id = await longThread(rig);
    await rig.client.post(`/api/code/sessions/${id}/compact`, {});
    await until(() => texts(rig!, id).includes("not enough conversation"), "the plain line");
  });
});

// The real pinned Pi: the same launch script the hub's sandbox runs, against a fake model server. Pi's own compaction writes a summary and ends
// with a compaction_end event; a session this small only compacts once its history is longer than what Pi keeps.
describe("R8 real Pi compaction", () => {
  test("/compact becomes Pi's own compaction on the hub's launch script", async () => {
    const root = mkdtempSync(join(tmpdir(), "maipai-pi-compact-"));
    const workspace = join(root, "workspace"); mkdirSync(workspace, { recursive: true });
    const packageDir = resolve("../../commons-tags/code-agent-code-agent-v0.2.1/code-agent");
    const piBinDir = resolve("../node_modules/.bun/@earendil-works+pi-coding-agent@1.6.0+637dcc1192f1054b/node_modules/.bin");
    const asked: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const body = await req.json() as { messages?: { role: string; content: unknown }[] }; asked.push(JSON.stringify(body.messages ?? []).slice(0, 4000));
      const chunk = (d: unknown, f: string | null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta: d, finish_reason: f }], ...(f ? { usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } } : {}) })}\n\n`;
      return new Response(chunk({ role: "assistant", content: "Noted." }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } });
    let stderr = "";
    const real: ExecSandbox = {
      start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined,
      exec: (i: ExecInput) => (async function* (): AsyncIterable<ExecChunk> {
        if (isVersionCheck(i)) { yield* versionReply(); return; }
        if (!isPiRound(i)) { yield { exit: 0 }; return; }
        const argv = [...i.argv]; argv[2] = argv[2]!.replaceAll("/opt/maipai-code", packageDir);
        const env = { ...process.env, ...i.env, PI_CODING_AGENT_DIR: join(root, "agent"), PI_SESSION_DIR: join(root, "sessions"), PI_TODO_EXTENSION: (i.env!.PI_TODO_EXTENSION ?? "").replaceAll("/opt/maipai-code", packageDir), PATH: `${piBinDir}:${process.env.PATH}` };
        const child = Bun.spawn(argv, { cwd: workspace, env, stdout: "pipe", stderr: "pipe" });
        const [stdout, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        stderr += err;
        if (stdout) yield { stream: "stdout", text: stdout };
        yield { exit };
      })(),
    };
    try {
      stackWindow(500_000);
      rig = await localRig(() => [], { sandbox: real, gateway: `http://127.0.0.1:${server.port}/v1` });
      const id = await rig.create("ask");
      const big = (n: number) => `Part ${n}. ${"The thermostat schedule needs a careful rewrite. ".repeat(1900)}`;
      await turnFinished((await rig.say(id, big(1))).body.turn_id!);
      await turnFinished((await rig.say(id, big(2))).body.turn_id!);
      const res = await rig.client.post(`/api/code/sessions/${id}/compact`, { keep_last: 1 });
      expect(res.status).toBe(200);
      const parts = () => JSON.stringify(listCodingMessages(rig!.owner.id, id).map((m) => [m.role, m.parts.map((p) => (p.type === "text" ? p.text.slice(0, 120) : p.type))])).slice(-1500);
      await until(() => /Compacted|not enough conversation|could not be compacted/.test(texts(rig!, id)), "the compaction answer", 60_000).catch((e) => { throw new Error(`${e.message}; stderr=${stderr.slice(-800)}; parts=${parts()}; status=${JSON.stringify(rig!.rounds.length)}`); });
      expect(texts(rig, id)).toContain("Compacted: older steps are summarized");
      expect(asked.some((m) => /summar/i.test(m))).toBe(true);
      expect(stderr).not.toMatch(/Error/);
    } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
});
