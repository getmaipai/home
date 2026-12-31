// A held run is started with the speaker the edge clip proves, and is reused only when the final check finds the same speaker and room.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { addBenchTeen, createBenchPeople, startRecordingProxy } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { db, sqlite } from "@/db";
import { conversationTurns, devices } from "@/db/schema";
import { speakerEvidenceOf } from "@/lib/conversationHistory";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetOpenToEveryoneForTests, openToEveryone } from "@/lib/openToEveryone";
import { setHouseholdSettingValue } from "@/lib/settings";
import { newSpeculationHold } from "@/lib/speculation";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import * as voiceMatch from "@/lib/voiceMatch";
import type { PersonRow } from "@/types";

const DEVICE = "device-heldspeaker1";
const LINE = "Rivet, what time is it";
const faceAt = (bearing: number) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 10, align_ms: 20, looked: true, faces: [{ bearing_deg: bearing, width_px: 80, age_ms: 100 }] });
const faceAtVoice = [faceAt(12), faceAt(8)];
const second = { ...faceAt(10), faces: [{ bearing_deg: 10, width_px: 80, age_ms: 100 }, { bearing_deg: 90, width_px: 80, age_ms: 100 }] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const spies: Array<{ mockRestore(): void }> = [];

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  const now = new Date().toISOString();
  db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: people.owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __resetOpenToEveryoneForTests(); });

type Voice = "agree" | "disagree" | null;
type Run = { opts: Record<string, unknown>; released: boolean };
/** A fake turn whose first words take `thinkMs`, standing in for the model. */
function fakeTurn(thinkMs = 0) {
  const runs: Run[] = [];
  const run = ((_a: unknown, _s: string, _t: string, opts: Record<string, unknown>) => {
    const entry: Run = { opts, released: false };
    runs.push(entry);
    void (opts.speculation as { confirmed: Promise<boolean> } | undefined)?.confirmed.then((ok) => { entry.released = ok; });
    const ready = sleep(thinkMs);
    async function* tokens() { await ready; yield "Nothing today. "; return { done: true }; }
    return Promise.resolve({ ok: true, kind: "stream", conversationId: "conv-held", signal: { target: "chat", repair: "none" }, cueSuppressed: false, tokens: tokens(), finalize: () => ({}) }) as never;
  }) as never;
  return { runs, run };
}

/** One line through the socket: the edge clip, then the final gate and the reply. Returns the runs and the time from the final words to the first words back. */
async function line(input: { actor?: PersonRow; edge: Voice; final: Voice; edgeFaces?: unknown[]; finalFaces?: unknown[]; between?: () => void; thinkMs?: number; finalText?: string }) {
  const verdict = spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValueOnce(input.edge as never).mockResolvedValueOnce(input.final as never);
  spies.push(verdict);
  const { runs, run } = fakeTurn(input.thinkMs);
  const deps = makeDuplexDeps(input.actor ?? people.owner, run, DEVICE);
  const edgeFaces = input.edgeFaces ?? faceAtVoice;
  // An adult whose edge clip is never checked takes no verdict, so the final one is the only one queued.
  if ((input.actor ?? people.owner).role !== "owner") verdict.mockReset().mockResolvedValue(input.final as never);
  deps.edge?.(LINE, undefined, { clip: new Float32Array(16000), evidence: edgeFaces, evidenceAgeS: edgeFaces.map(() => 0) });
  await sleep(input.thinkMs ? input.thinkMs + 50 : 20);
  input.between?.();
  const text = input.finalText ?? LINE;
  const from = performance.now();
  await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), evidence: input.finalFaces ?? edgeFaces, evidenceAgeS: (input.finalFaces ?? edgeFaces).map(() => 0) });
  let firstMs = 0;
  for await (const _ of deps.reply(text, [])) if (!firstMs) firstMs = performance.now() - from;
  return { runs, firstMs };
}
const evidenceOf = (run: Run | undefined) => run?.opts.speakerEvidence as { person: string; level: string; basis: string } | undefined;

describe("a held run and who is speaking", () => {
  test("the same confirmed speaker at the edge and at the end: one run, with that evidence, released only at the end", async () => {
    const { runs } = await line({ edge: "agree", final: "agree" });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.opts.speculation).toBeDefined();
    expect(evidenceOf(runs[0])).toEqual({ person: people.owner.id, basis: "voice_and_face", level: "confirmed" });
    expect(runs[0]?.released).toBe(true);
  });

  const reruns: Array<[string, Parameters<typeof line>[0] extends infer I ? () => I : never]> = [
    ["unconfirmed at the edge, confirmed at the end", () => ({ edge: null, final: "agree" })],
    ["confirmed at the edge, unconfirmed at the end", () => ({ edge: "agree", final: "disagree" })],
    ["a different basis (voice alone, then voice and face)", () => ({ edge: "agree", final: "agree", edgeFaces: [], finalFaces: faceAtVoice })],
    ["another face appeared, so the speaker is no longer alone", () => ({ edge: "agree", final: "agree", finalFaces: [...faceAtVoice, second] })],
    ["the robot was opened to everyone in between", () => ({ edge: "agree", final: "agree", between: () => openToEveryone(DEVICE) })],
  ];
  for (const [name, input] of reruns) {
    test(`runs again: ${name}`, async () => {
      const { runs } = await line(input());
      expect(runs).toHaveLength(2);
      expect(runs[0]?.released).toBe(false);
      expect(runs[1]?.opts.speculation).toBeUndefined();
    });
  }

  test("unconfirmed both times is reused as before, with no evidence", async () => {
    const { runs } = await line({ edge: null, final: null });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.opts.speakerEvidence).toBeUndefined();
    expect(runs[0]?.released).toBe(true);
  });

  test("a teen or child robot carries no evidence in the held run, whatever the voice check says", async () => {
    for (const actor of [addBenchTeen(people), people.child]) {
      const { runs } = await line({ actor, edge: "agree", final: "agree" });
      expect(runs[0]?.opts.speakerEvidence).toBeUndefined();
    }
  });

  test("different final words still discard a confirmed held run", async () => {
    const { runs } = await line({ edge: "agree", final: "agree", finalText: `${LINE} tomorrow` });
    expect(runs).toHaveLength(2);
    expect(runs[0]?.released).toBe(false);
  });

  test("timing: the confirmed speaker's first words no longer wait for a second run", async () => {
    const reused = await line({ edge: "agree", final: "agree", thinkMs: 400 });
    const rerun = await line({ edge: null, final: "agree", thinkMs: 400 });
    console.info(`[timing] first words after the final: reused ${Math.round(reused.firstMs)} ms, run again ${Math.round(rerun.firstMs)} ms (400 ms fake model)`);
    expect(reused.runs).toHaveLength(1);
    expect(rerun.firstMs - reused.firstMs).toBeGreaterThan(250);
  });
});

describe("a held run with a confirmed speaker, through the real turn", () => {
  async function engine<T>(fn: () => Promise<T>): Promise<T> {
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const server = startStubLlmServer(0, { scriptedChatReply: () => "Sure." });
    const proxy = startRecordingProxy(server.url);
    process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
    __resetLlmSupervisorForTests();
    try { return await fn(); } finally { proxy.stop(); await server.stop(); }
  }
  const stored = () => db.select().from(conversationTurns).all();
  /** Every table's rows. The conversation itself is left out: any run opens it, held or not. */
  const rows = () => (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '%fts%' AND name != 'conversations'").all() as { name: string }[])
    .map((t) => `${t.name} ${JSON.stringify(sqlite.prepare(`SELECT * FROM "${t.name}"`).all())}`);

  for (const [name, text] of [["a plain question", "hello there, how are you today"], ["a command", "remind me to water the plants"], ["forget", "forget that"]] as const) {
    for (const confirm of [true, false]) {
      test(`${name}: nothing is written before the confirmation (confirmed: ${confirm})`, async () => {
        setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
        const hold = newSpeculationHold();
        const speaker = { person: people.owner.id, basis: "voice_and_face" as const, level: "confirmed" as const };
        await engine(async () => {
          const before = rows();
          const result = await runTurnNextStream(people.owner, "robot", text, { spoken: true, deviceId: DEVICE, speculation: { confirmed: hold.promise }, speakerEvidence: speaker, present: [speaker] });
          if (!result.ok || result.kind !== "stream") throw new Error(`expected a stream: ${JSON.stringify(result)}`);
          const drained = (async () => { for await (const _ of result.tokens) { /* drain */ } })().catch(() => {});
          await sleep(700);
          expect(rows()).toEqual(before);
          hold.resolve(confirm);
          await drained;
          await sleep(200);
          if (!confirm) expect(stored()).toHaveLength(0);
          else {
            expect(stored()).toHaveLength(1);
            expect(speakerEvidenceOf(stored()[0]!)).toEqual(speaker);
          }
        });
      }, 20_000);
    }
  }
});
