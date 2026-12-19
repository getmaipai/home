import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { makeTranscriber } from "@/lib/duplexSpeech";
import { __resetUnheardForTests } from "@/lib/unheardLine";

// The robot voice call: a mumble gets the FEEL-1 line, and the turn's FEEL-9 cue reaches the body.
beforeEach(() => { resetDb(); __resetUnheardForTests(); });
afterEach(() => __resetUnheardForTests());

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("robot voice path", () => {
  test("the transcriber passes on sound-with-no-words, and only that", () => {
    let emit: (msg: unknown) => void = () => {};
    const transcriber = makeTranscriber((send) => { emit = send; return { pushPcm() {}, close() {} }; });
    emit({ t: "no_speech" });
    expect(transcriber.push(new Int16Array(160))).toEqual([]);
    emit({ t: "no_speech", heard_sound: true });
    expect(transcriber.push(new Int16Array(160))).toEqual([{ type: "unheard" }]);
  });

  test("a mumble in an engaged call is answered with the line; later noise in a quiet call is not", async () => {
    let clock = 0;
    const said: string[] = [];
    const deps: DuplexDeps = {
      transcribe: { push: () => [{ type: "unheard" as const }] },
      reply: async function* () { yield "model reply"; },
      synthesize: (sentence) => (async function* () { said.push(sentence); yield new Int16Array(320); })(),
      unheardLine: () => "Say that again?",
      now: () => clock,
    };
    const session = createDuplexSession(deps, () => {});
    session.audio(new Int16Array(320)); for (let i = 0; i < 5; i++) await settle();
    expect(said).toEqual(["Say that again?"]);
    session.close();
    said.length = 0;
    const later = createDuplexSession(deps, () => {});
    clock += 120; later.audio(new Int16Array(320)); for (let i = 0; i < 5; i++) await settle();
    expect(said).toEqual([]);
    later.close();
  });

  test("with ambient listening, a sound that gets named is not answered with 'say that again'; a mumble still is", async () => {
    for (const bark of [true, false]) {
      let clock = 0, frames = 0;
      let named: (event: { class: string }) => void = () => {};
      const said: string[] = [];
      const session = createDuplexSession({
        transcribe: { push: () => (frames++ === 0 ? [{ type: "unheard" as const }] : []) },
        reply: async function* () { yield "model reply"; },
        synthesize: (sentence) => (async function* () { said.push(sentence); yield new Int16Array(320); })(),
        unheardLine: () => "Say that again?",
        ambient: { push() {}, onSound: (cb) => { named = cb; }, close() {} },
        now: () => clock,
      }, () => {});
      const frame = async () => { session.audio(new Int16Array(320)); for (let i = 0; i < 5; i++) await settle(); };
      await frame();
      expect(said).toEqual([]);                 // held until the sound has had time to be named
      clock = 1; if (bark) named({ class: "dog_bark" });
      clock = 3; await frame();
      expect(said).toEqual(bark ? [] : ["Say that again?"]);
      session.close();
    }
  });

  test("a turn's cue reaches the duplex caller with its bearing", async () => {
    const status = { drain: (() => { let once = true; return () => once ? (once = false, [{ type: "status", text: "x", stage: "thinking" }, { type: "cue", cue: "notice" }]) : []; })() };
    async function* tokens() { yield "Hi there. "; }
    const deps = makeDuplexDeps({ id: "person-sage" } as never, (async () => ({ ok: true, kind: "stream", conversationId: "c", tokens: tokens(), status, finalize: () => ({}) })) as never);
    const cues: unknown[] = [];
    for await (const _ of deps.reply("good morning", [], { onCue: (cue) => cues.push(cue), directionRad: 0.5 })) { /* drain */ }
    expect(cues).toEqual([{ type: "cue", cue: "notice", bearing_rad: 0.5 }]);
  });
});
