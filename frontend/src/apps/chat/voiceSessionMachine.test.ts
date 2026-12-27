import { describe, expect, test } from "bun:test";
import type { VoiceMode } from "@maipai/ui/src/elements/voice-conversation";
import { decideFinal, nextSessionState, SESSION_START, type FinalInput, type SessionEvent, type SessionState } from "@/apps/chat/voiceSessionMachine";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const base: FinalInput = { text: "tell me more", normalized: "tell me more", reaction: false, continuePhrase: false, ownReactionEcho: false, ownEcho: false, hasResumeNote: false, mode: "listening", bargeIn: false, replySpeaking: false, muted: false, paused: false };

describe("final transcript decision", () => {
  test("her own reaction played back, then her own echo, are dropped before anything else", () => {
    expect(decideFinal({ ...base, ownReactionEcho: true, ownEcho: true }).kind).toBe("drop_own_reaction");
    expect(decideFinal({ ...base, ownEcho: true }).kind).toBe("drop_echo");
  });
  test("after a cut-in, quiet, a reaction or go on carries her on; real words are a new turn", () => {
    const r = { ...base, hasResumeNote: true, mode: "listening" as VoiceMode };
    expect(decideFinal({ ...r, normalized: "", text: "" }).kind).toBe("resume_note");
    expect(decideFinal({ ...r, reaction: true }).kind).toBe("resume_note");
    expect(decideFinal({ ...r, continuePhrase: true }).kind).toBe("resume_note");
    expect(decideFinal(r).kind).toBe("send");
    expect(decideFinal({ ...r, mode: "thinking" }).kind).toBe("send");
  });
  test("go on after a reply cut off before it was all written is a turn, so the model continues from what was heard", () => {
    const r = { ...base, hasResumeNote: true, resumeComplete: false, mode: "listening" as VoiceMode };
    expect(decideFinal({ ...r, continuePhrase: true }).kind).toBe("send");
    expect(decideFinal({ ...r, normalized: "", text: "" }).kind).toBe("resume_note");
    expect(decideFinal({ ...r, reaction: true }).kind).toBe("resume_note");
  });
  test("while she speaks with barge-in on: noise or a reaction carries on, words stop her", () => {
    const s = { ...base, bargeIn: true, replySpeaking: true, mode: "speaking" as VoiceMode };
    expect(decideFinal({ ...s, normalized: "", text: "" })).toMatchObject({ kind: "reaction_carry_on", words: 0 });
    expect(decideFinal({ ...s, normalized: "oh wow", text: "oh wow", reaction: true })).toMatchObject({ kind: "reaction_carry_on", words: 2 });
    expect(decideFinal({ ...s, paused: true, continuePhrase: true }).kind).toBe("reaction_carry_on");
    expect(decideFinal({ ...s, continuePhrase: true }).kind).toBe("send");
    expect(decideFinal(s)).toMatchObject({ kind: "send", stopForWords: 3 });
    expect(decideFinal({ ...s, muted: true })).toMatchObject({ kind: "send", stopForWords: 0 });
  });
  test("a final while she thinks interrupts the turn when barge-in is on", () => {
    expect(decideFinal({ ...base, bargeIn: true, mode: "thinking" })).toMatchObject({ kind: "send", interruptThinking: true });
    expect(decideFinal({ ...base, bargeIn: true, mode: "thinking", muted: true })).toMatchObject({ kind: "send", interruptThinking: false });
  });
  test("an empty final is never sent; the one-turn loop listens again", () => {
    expect(decideFinal({ ...base, text: "", normalized: "" })).toMatchObject({ kind: "empty", relisten: true });
    expect(decideFinal({ ...base, text: "", normalized: "", bargeIn: true })).toMatchObject({ kind: "empty", relisten: false });
  });
  test("a person's words are remembered as an accepted cut-in, noise is not", () => {
    expect(decideFinal(base)).toMatchObject({ markCutIn: true });
    expect(decideFinal({ ...base, text: "", normalized: "" })).toMatchObject({ markCutIn: false });
  });
});

const EVENTS: SessionEvent[] = [
  { t: "open" }, { t: "close" }, { t: "ready" }, { t: "mic_failed" }, { t: "speaking_started" }, { t: "speaking_ended" },
  { t: "final_sent" }, { t: "no_speech" }, { t: "server_error" }, { t: "connection_error" }, { t: "interrupt" }, { t: "idle_elapsed", speech: false }, { t: "idle_elapsed", speech: true },
];

describe("live voice session machine", () => {
  test("a closed session ignores everything but open", () => {
    for (const event of EVENTS.filter((e) => e.t !== "open")) {
      const step = nextSessionState({ ...SESSION_START, open: false }, event, { bargeIn: false, idleCloseMs: 5 });
      expect(step.state.open).toBe(false);
      expect(step.effects).toEqual([]);
    }
  });
  test("a lost connection retries twice, then tells the person and closes", () => {
    const cfg = { bargeIn: false, idleCloseMs: null };
    const state: SessionState = nextSessionState(SESSION_START, { t: "open" }, cfg).state;
    const one = nextSessionState(state, { t: "connection_error" }, cfg);
    expect(one.effects).toContainEqual({ k: "retry", attempt: 0 });
    const two = nextSessionState(one.state, { t: "connection_error" }, cfg);
    expect(two.effects).toContainEqual({ k: "retry", attempt: 1 });
    const three = nextSessionState(two.state, { t: "connection_error" }, cfg);
    expect(three.effects).toContainEqual({ k: "problem", kind: "listening_lost" });
    expect(three.state.open).toBe(false);
  });
  test("ready resets the retry count", () => {
    const cfg = { bargeIn: false, idleCloseMs: null };
    let s = nextSessionState(SESSION_START, { t: "open" }, cfg).state;
    s = nextSessionState(s, { t: "connection_error" }, cfg).state;
    s = nextSessionState(s, { t: "ready" }, cfg).state;
    expect(s.retries).toBe(0);
  });
  test("a server error ends the call with the engine problem, once", () => {
    const cfg = { bargeIn: false, idleCloseMs: null };
    const s = nextSessionState(SESSION_START, { t: "open" }, cfg).state;
    const step = nextSessionState(s, { t: "server_error" }, cfg);
    expect(step.effects).toContainEqual({ k: "problem", kind: "listening_engine" });
    expect(step.state.open).toBe(false);
    expect(nextSessionState(step.state, { t: "connection_error" }, cfg).effects).toEqual([]);
  });
  test("the reply ending always leaves speaking and thinking; the one-turn loop re-listens", () => {
    for (const bargeIn of [false, true]) {
      for (const mode of ["speaking", "thinking"] as const) {
        const step = nextSessionState({ ...SESSION_START, open: true, mode }, { t: "speaking_ended" }, { bargeIn, idleCloseMs: null });
        expect(step.state.mode).toBe("listening");
        expect(step.effects.some((e) => e.k === "relisten")).toBe(!bargeIn);
      }
    }
    expect(nextSessionState({ ...SESSION_START, open: true, mode: "connecting" }, { t: "speaking_ended" }, { bargeIn: false, idleCloseMs: null }).state.mode).toBe("connecting");
  });
  test("idle close fires only while listening and nobody is talking", () => {
    const cfg = { bargeIn: false, idleCloseMs: 8000 };
    const listening = { ...SESSION_START, open: true, mode: "listening" as VoiceMode };
    expect(nextSessionState(listening, { t: "idle_elapsed", speech: false }, cfg).state.open).toBe(false);
    expect(nextSessionState(listening, { t: "idle_elapsed", speech: true }, cfg).state.open).toBe(true);
    expect(nextSessionState({ ...listening, mode: "speaking" }, { t: "idle_elapsed", speech: false }, cfg).state.open).toBe(true);
    expect(nextSessionState(listening, { t: "idle_elapsed", speech: false }, { bargeIn: false, idleCloseMs: null }).state.open).toBe(true);
  });
  test("seeded random walk: never an impossible state, and the session can always get out", () => {
    for (const bargeIn of [false, true]) {
      for (let seed = 1; seed <= 300; seed++) {
        const next = rng(seed * 7 + (bargeIn ? 1 : 0));
        const cfg = { bargeIn, idleCloseMs: next() < 0.5 ? 8000 : null };
        let state: SessionState = SESSION_START;
        for (let i = 0; i < 80; i++) {
          const event = EVENTS[Math.floor(next() * EVENTS.length)]!;
          const step = nextSessionState(state, event, cfg);
          state = step.state;
          expect(["connecting", "listening", "thinking", "speaking"]).toContain(state.mode);
          expect(state.retries).toBeGreaterThanOrEqual(0);
          expect(state.retries).toBeLessThanOrEqual(2);
          if (!state.open) expect(step.effects.filter((e) => e.k === "relisten" || e.k === "retry")).toEqual([]);
          // Never stuck: from any state, ending the reply then closing reaches a closed session.
          let probe = nextSessionState(state, { t: "speaking_ended" }, cfg).state;
          probe = nextSessionState(probe, { t: "close" }, cfg).state;
          expect(probe.open).toBe(false);
          // And a reply that ends always lands in listening (or stays connecting before the socket is ready).
          const ended = nextSessionState({ ...state, open: true, mode: "speaking" }, { t: "speaking_ended" }, cfg).state;
          expect(ended.mode).toBe("listening");
        }
      }
    }
  });
});
