// VOICE-DUPLEX-PARTNER-GATE: while a reply is active, an overlap goes through
// the partner gate before it flushes or cancels the reply or opens a new turn.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { createDuplexSession, GATE_BUDGET_MS } from "@/lib/duplexSession";
import { makeDuplexDeps, partnerNameFor } from "@/lib/duplexDeps";
import { companionInfo } from "@/lib/robotCompanion";
import { currentCompanionId } from "@/lib/companionsApp";
import { resetDb } from "../../tests/reset-db";

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = (SAMPLE_RATE * 20) / 1000; // one 20 ms mic frame

type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string };

type SentMsg =
  | { type: "listen"; reason: "reply_expected"; seconds: number }
  | { type: "trace"; on: boolean; id?: string }
  | { type: "hearing_help"; on: boolean; reason: string }
  | Uint8Array
  | { type: "audio"; generation: number }
  | { type: "flush"; generation: number; fade_ms: number }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; value: "listening" | "thinking" | "speaking" }
  | { type: "look" }
  | { type: "command"; name: string }
  | { type: "cue"; cue: "notice" | "offer" | "relax"; bearing_rad?: number }
  | { type: "cue"; cue: "mood"; mood: string }
  | { type: "cue"; cue: "go_on" };

type GateCall = { clip: Float32Array; text: string; sustainedMs: number };

function micFrame(amplitude = 4000): Int16Array {
  const frame = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
  return frame;
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function wait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function makeFakes(transcriptScript: TranscriptEvent[][], sentences: string[] = [], sentenceMs = 700) {
  let clock = 0;
  const sent: SentMsg[] = [];
  const replyHistory: { role: "user" | "assistant"; text: string }[][] = [];
  let pushCount = 0;
  const transcribe = {
    push(_pcm: Int16Array): TranscriptEvent[] {
      const batch = transcriptScript[pushCount];
      pushCount += 1;
      return batch ? [...batch] : [];
    },
  };
  async function* reply(text: string, history: { role: "user" | "assistant"; text: string }[]) {
    replyHistory.push(history.map((entry) => ({ ...entry })));
    void text;
    for (const sentence of sentences) yield sentence;
  }
  function synthesize(sentence: string): AsyncIterable<Int16Array> {
    void sentence;
    const samples = new Int16Array(Math.round((sentenceMs / 1000) * SAMPLE_RATE));
    return {
      async *[Symbol.asyncIterator]() {
        yield samples;
      },
    };
  }
  return {
    deps: { transcribe, reply, synthesize, now: () => clock },
    sent,
    replyHistory,
    advance(seconds: number) {
      clock += seconds;
    },
  };
}

function audioBytes(sent: SentMsg[]): Uint8Array[] {
  return sent.filter((msg): msg is Uint8Array => msg instanceof Uint8Array);
}

function totalAudioMs(chunks: Uint8Array[]): number {
  let bytes = 0;
  for (const chunk of chunks) bytes += chunk.byteLength;
  return (bytes / 2 / SAMPLE_RATE) * 1000;
}

function nonAudio(sent: SentMsg[]) {
  return sent.filter((msg): msg is Exclude<SentMsg, Uint8Array> => !(msg instanceof Uint8Array));
}

function audioGenerations(sent: SentMsg[]): number[] {
  return nonAudio(sent)
    .filter((msg): msg is { type: "audio"; generation: number } => msg.type === "audio")
    .map((msg) => msg.generation);
}

function userFinals(sent: SentMsg[]): string[] {
  return nonAudio(sent)
    .filter((msg): msg is { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean } => msg.type === "transcript")
    .map((msg) => msg.text);
}

function flushesWith(sent: SentMsg[], fadeMs: number) {
  return nonAudio(sent).filter(
    (msg): msg is { type: "flush"; generation: number; fade_ms: number } =>
      msg.type === "flush" && msg.fade_ms === fadeMs,
  );
}

/** Frames that keep the session voiced without emitting anything new. */
function voicedFrames(count: number, text = "the tv is loud"): TranscriptEvent[][] {
  return Array.from({ length: count }, () => [{ type: "partial", text }] as TranscriptEvent[]);
}

describe("duplex session gate wiring", () => {
  test("a gate that ignores keeps the reply playing and starts no turn", async () => {
    const fakes = makeFakes(
      [
        [{ type: "final", text: "explain the bridge project" }],
        ...voicedFrames(4),
        [{ type: "speechEnd" }, { type: "final", text: "the tv is loud" }],
        ...voicedFrames(20),
      ],
      Array.from({ length: 12 }, (_, i) => `Sentence number ${i}.`),
    );
    const calls: GateCall[] = [];
    const deps = {
      ...fakes.deps,
      gate: (input: GateCall) => {
        calls.push(input);
        return Promise.resolve<"take" | "ignore">("ignore");
      },
    };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 5; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    const msBeforeFinal = totalAudioMs(audioBytes(fakes.sent));

    // The overlap final lands here while the reply is still playing.
    fakes.advance(0.02);
    session.audio(micFrame());
    session.tick();
    await settle();

    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toBe("the tv is loud");
    expect(calls[0]!.clip).toBeInstanceOf(Float32Array);
    expect(calls[0]!.clip.length).toBeGreaterThan(0);
    expect(typeof calls[0]!.sustainedMs).toBe("number");
    // No new turn: exactly one generation was ever announced.
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    expect(userFinals(fakes.sent)).toContain("the tv is loud");

    // The reply keeps playing after the ignored remark.
    for (let i = 0; i < 20; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(msBeforeFinal);
    session.close();
  });

  test("a gate that takes cuts the running reply on a stop word", async () => {
    const fakes = makeFakes(
      [
        [{ type: "final", text: "read the summary" }],
        ...voicedFrames(2),
        [{ type: "final", text: "stop" }],
        ...voicedFrames(10),
      ],
      Array.from({ length: 12 }, (_, i) => `Sentence number ${i}.`),
    );
    const calls: GateCall[] = [];
    const deps = {
      ...fakes.deps,
      gate: (input: GateCall) => {
        calls.push(input);
        return Promise.resolve<"take" | "ignore">("take");
      },
    };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 15; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(calls.some((call) => call.text === "stop")).toBe(true);
    expect(flushesWith(fakes.sent, 120).length).toBeGreaterThan(0);
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    session.close();
  });

  test("a gate error means take", async () => {
    const fakes = makeFakes(
      [
        [{ type: "final", text: "read the summary" }],
        ...voicedFrames(2),
        [{ type: "final", text: "stop" }],
        ...voicedFrames(10),
      ],
      Array.from({ length: 12 }, (_, i) => `Sentence number ${i}.`),
    );
    const deps = {
      ...fakes.deps,
      gate: () => Promise.reject(new Error("engine dropped the socket")),
    };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 15; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(flushesWith(fakes.sent, 120).length).toBeGreaterThan(0);
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    session.close();
  });

  test("a gate slower than the budget means take", async () => {
    const fakes = makeFakes(
      [
        [{ type: "final", text: "read the summary" }],
        ...voicedFrames(2),
        [{ type: "final", text: "what about the roof" }],
        ...voicedFrames(60),
      ],
      Array.from({ length: 12 }, (_, i) => `Sentence number ${i}.`),
    );
    const deps = {
      ...fakes.deps,
      gate: () => wait(GATE_BUDGET_MS + 200).then(() => "ignore" as const),
    };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 3; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioGenerations(fakes.sent)).toEqual([1]);

    // The overlap final lands here; the slow gate must not hold up the decision.
    fakes.advance(0.02);
    session.audio(micFrame());
    session.tick();
    await wait(GATE_BUDGET_MS + 60);

    // The budget ran out, so the turn started even though the gate said ignore.
    expect(audioGenerations(fakes.sent)).toEqual([1, 2]);
    expect(fakes.replyHistory.length).toBeGreaterThanOrEqual(2);
    session.close();
  });

  test("the gate is not consulted while no reply is active", async () => {
    const fakes = makeFakes([[{ type: "final", text: "tell me a short story" }], ...voicedFrames(10)], [
      "Once there was a fox.",
      "The lantern glowed.",
    ]);
    const calls: GateCall[] = [];
    const deps = {
      ...fakes.deps,
      gate: (input: GateCall) => {
        calls.push(input);
        return Promise.resolve<"take" | "ignore">("ignore");
      },
    };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 12; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(calls).toHaveLength(0);
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    session.close();
  });

  test("with no gate dep two contentful finals behave exactly as before", async () => {
    const fakes = makeFakes(
      [
        [{ type: "final", text: "read the summary" }],
        ...voicedFrames(2),
        [{ type: "final", text: "and what about the roof" }],
        ...voicedFrames(10),
      ],
      Array.from({ length: 12 }, (_, i) => `Sentence number ${i}.`),
    );
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 15; i += 1) {
      fakes.advance(0.02);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(audioGenerations(fakes.sent)).toEqual([1, 2]);
    expect(fakes.replyHistory.length).toBeGreaterThanOrEqual(2);
    session.close();
  });
});

describe("makeDuplexDeps gate", () => {
  const GATE_KEY = "voice.duplex_partner_gate";

  function addPerson(id: string, role: string) {
    const now = new Date().toISOString();
    db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
    return db.select().from(people).all().find((person) => person.id === id)!;
  }

  function setPersonSetting(personId: string, key: string, value: unknown) {
    db.insert(settingsValues)
      .values({ scope: `person:${personId}`, key, value: JSON.stringify(value), hlc: "2:0:test", source: "user", updatedAt: new Date().toISOString() })
      .run();
  }

  /** A distinct unit spike per seed, long enough to satisfy the print shape check. */
  function print(seed: number): number[] {
    return Array.from({ length: 192 }, (_, i) => (i === seed - 1 ? 1 : 0));
  }

  let embedCalls: { wav: Uint8Array }[];
  let nextPrint: number;

  beforeEach(() => {
    resetDb();
    embedCalls = [];
    nextPrint = 1;
  });

  afterEach(() => {
    __setStackClientForTests(null);
    resetDb();
    __resetSettingsCacheForTests();
  });

  function installStack(embedding: () => number[]) {
    __setStackClientForTests({
      speakerEmbedding: async (_form: FormData, _opts?: { timeoutMs?: number }) => {
        const buffer = await new Response(_form.get("file") as Blob).arrayBuffer();
        embedCalls.push({ wav: new Uint8Array(buffer) });
        return { data: { model_id: "nemo-titanet-small-v1", dim: 192, embedding: embedding() } };
      },
    } as never);
  }

  test("carries no gate at all while the setting is off", () => {
    const actor = addPerson("person-sage", "adult");
    // The switch is on by default (owner, 2026-12-21), so off is set explicitly.
    expect(setHouseholdSettingValue(GATE_KEY, false).ok).toBe(true);
    __resetSettingsCacheForTests();
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(deps.gate).toBeUndefined();
  });

  test("carries a gate once voice.duplex_partner_gate is on", () => {
    const actor = addPerson("person-marlow", "adult");
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(typeof deps.gate).toBe("function");
  });

  test("takes when the companion name is said and remembers the print for this session only", async () => {
    const actor = addPerson("person-nova", "adult");
    setPersonSetting(actor.id, "persona.active_id", "buddy");
    setPersonSetting(actor.id, "person.voice.match", true);
    setPersonSetting(actor.id, "person.voice_print.enrollment", true);
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    installStack(() => print(nextPrint));

    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const clip = new Float32Array(SAMPLE_RATE / 2).fill(0.1);

    // Rule 1: the companion's own name in the text takes the floor.
    expect(await deps.gate!({ clip, text: "hey Buddy, are you there", sustainedMs: 200 })).toBe("take");
    expect(embedCalls).toHaveLength(1);
    // The WAV header carries the duplex sample rate.
    const view = new DataView(embedCalls[0]!.wav.buffer);
    expect(view.getUint32(24, true)).toBe(SAMPLE_RATE);

    // Rule 2: that same voice is now a known partner, so a short remark takes too.
    expect(await deps.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("take");

    // A fresh session starts with no partners, so the same voice is background.
    const second = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(await second.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("ignore");
  });

  test("grades overlaps against the companion name", async () => {
    const actor = addPerson("person-sage", "adult");
    setPersonSetting(actor.id, "person.voice.match", true);
    setPersonSetting(actor.id, "person.voice_print.enrollment", true);
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    installStack(() => print(nextPrint));

    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const clip = new Float32Array(SAMPLE_RATE / 4).fill(0.2);
    // Nothing stored for persona.active_id resolves to the default companion.
    const defaultName = companionInfo(currentCompanionId(actor))!.name;
    expect(partnerNameFor(actor)).toBe(defaultName);
    expect(await deps.gate!({ clip, text: `hey ${defaultName}, come here`, sustainedMs: 200 })).toBe("take");
    // The same voice is now a known partner, so a short remark takes too.
    expect(await deps.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("take");
  });

  test("prints nothing for a child and sends no clip to the engine", async () => {
    const actor = addPerson("person-pip", "child");
    setPersonSetting(actor.id, "person.voice.match", true);
    setPersonSetting(actor.id, "person.voice_print.enrollment", true);
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    installStack(() => print(nextPrint));

    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const clip = new Float32Array(SAMPLE_RATE / 4).fill(0.2);
    // Without a print a short utterance from an unknown voice is background.
    expect(await deps.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("ignore");
    expect(embedCalls).toHaveLength(0);
    // Long enough speech still takes the floor.
    expect(await deps.gate!({ clip, text: "and then we walked home together", sustainedMs: 1500 })).toBe("take");
  });

  test("prints nothing while person.voice.match is off", async () => {
    const actor = addPerson("person-sage", "adult");
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    installStack(() => print(nextPrint));

    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const clip = new Float32Array(SAMPLE_RATE / 4).fill(0.2);
    expect(await deps.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("ignore");
    expect(embedCalls).toHaveLength(0);
  });

  test("keeps working when the engine cannot answer", async () => {
    const actor = addPerson("person-sage", "adult");
    setPersonSetting(actor.id, "person.voice.match", true);
    setPersonSetting(actor.id, "person.voice_print.enrollment", true);
    expect(setHouseholdSettingValue(GATE_KEY, true).ok).toBe(true);
    __resetSettingsCacheForTests();
    __setStackClientForTests({
      speakerEmbedding: async () => {
        throw new Error("Stack link is unreachable");
      },
    } as never);

    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const clip = new Float32Array(SAMPLE_RATE / 4).fill(0.2);
    expect(await deps.gate!({ clip, text: "the tv is loud", sustainedMs: 300 })).toBe("ignore");
    expect(embedCalls).toHaveLength(0);
    // Long enough speech still takes the floor without any print.
    expect(await deps.gate!({ clip, text: "okay thanks", sustainedMs: 1500 })).toBe("take");
  });
});
