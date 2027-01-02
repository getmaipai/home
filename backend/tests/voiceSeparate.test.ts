// The confidence gate and the waker sample (docs/design/voice-separation-2027-01-01.md, "Decision proposed"):
// the separated stream is used only on a strong voice match, the sample lives in memory only, and a failed or missing
// separation call always gives back the unseparated words.
import { describe, expect, test } from "bun:test";
import { encodeWav } from "../src/lib/sttSession";
import { BUSY_ROOM } from "../src/lib/busyRoomThresholds";
import { isOneVoice, makeVoiceSeparator, type SeparateReply } from "../src/lib/voiceSeparate";

const RATE = 16000;
function tone(seconds: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return out;
}
const b64 = (pcm: Float32Array) => Buffer.from(encodeWav(pcm, RATE)).toString("base64");
const clip = tone(3, 0.3);
const waker = [1, 0, 0, 0];

function reply(scoreA: number | null, scoreB: number | null, opts: { loudB?: boolean; shareA?: number } = {}): SeparateReply {
  const shareA = opts.shareA ?? 0.5;
  return {
    model_id: "fake",
    sample_rate: RATE,
    ms: 5,
    streams: [
      { audio_base64: b64(tone(3, 0.31)), score: scoreA, share: shareA },
      { audio_base64: b64(tone(3, opts.loudB === false ? 0.0001 : 0.2)), score: scoreB, share: opts.loudB === false ? 0.002 : 1 - shareA },
    ],
  };
}

function rig(given: SeparateReply | Error | null) {
  const calls: { reference: number[][] | undefined; bytes: number }[] = [];
  const heard: number[] = [];
  let now = 1000;
  const separator = makeVoiceSeparator({
    separate: async (body) => {
      calls.push({ reference: body.reference_embeddings, bytes: body.audio_base64.length });
      now += 40;
      if (given instanceof Error) throw given;
      return given;
    },
    transcribe: async (samples) => {
      heard.push(Math.round(Math.max(...samples.slice(0, 2000)) * 100));
      return heard.at(-1) === 31 ? "add eggs to the list" : "the bridge will stay closed";
    },
    now: () => now,
  });
  return { separator, calls, heard };
}

describe("voice separation gate", () => {
  test("with no waker sample it makes no call and keeps the words", async () => {
    const { separator, calls } = rig(reply(0.8, 0.1));
    expect(separator.hasSample()).toBe(false);
    const out = await separator.run(clip, "add eggs the bridge");
    expect(calls.length).toBe(0);
    expect(out).toEqual({ text: "add eggs the bridge", used: false, reason: "no_sample", secondVoice: null, ms: 0 });
  });

  test("a strong match uses the transcript of the matching stream and sends the sample as the reference", async () => {
    const { separator, calls, heard } = rig(reply(0.7, 0.08));
    separator.noteWaker(waker);
    const out = await separator.run(clip, "add eggs the bridge");
    expect(calls.length).toBe(1);
    expect(calls[0]!.reference).toEqual([waker]);
    expect(out.text).toBe("add eggs to the list");
    expect(out.used).toBe(true);
    expect(out.reason).toBe("strong");
    expect(out.ms).toBeGreaterThanOrEqual(40);
    expect(heard).toEqual([31]); // only the chosen stream is transcribed
  });

  test("the matching stream may be the second one", async () => {
    const { separator } = rig({ ...reply(0.05, 0.9), streams: [reply(0, 0).streams[1]!, { ...reply(0, 0).streams[0]!, score: 0.9 }] });
    separator.noteWaker(waker);
    const out = await separator.run(clip, "mixed");
    expect(out.used).toBe(true);
    expect(out.text).toBe("add eggs to the list");
  });

  test("a best match under the floor keeps the unseparated words", async () => {
    const { separator, heard } = rig(reply(BUSY_ROOM.USE_MIN_MATCH - 0.01, 0.0));
    separator.noteWaker(waker);
    const out = await separator.run(clip, "mixed words");
    expect(out).toMatchObject({ text: "mixed words", used: false, reason: "weak" });
    expect(heard).toEqual([]);
  });

  test("a best match too close to the other stream keeps the unseparated words", async () => {
    const { separator } = rig(reply(0.6, 0.6 - BUSY_ROOM.USE_MIN_GAP + 0.01));
    separator.noteWaker(waker);
    expect(await separator.run(clip, "mixed words")).toMatchObject({ text: "mixed words", used: false, reason: "weak" });
  });

  test("exactly at the floor and the gap counts as strong", async () => {
    const { separator } = rig(reply(BUSY_ROOM.USE_MIN_MATCH, BUSY_ROOM.USE_MIN_MATCH - BUSY_ROOM.USE_MIN_GAP));
    separator.noteWaker(waker);
    expect((await separator.run(clip, "mixed")).used).toBe(true);
  });

  test("missing scores are weak, and a missing second score counts as zero", async () => {
    const first = rig(reply(null, null));
    first.separator.noteWaker(waker);
    expect((await first.separator.run(clip, "mixed")).reason).toBe("weak");
    const second = rig(reply(0.7, null));
    second.separator.noteWaker(waker);
    expect((await second.separator.run(clip, "mixed")).used).toBe(true);
  });

  test("an empty transcript of the chosen stream keeps the unseparated words", async () => {
    const { separator } = rig(reply(0.7, 0.1));
    separator.noteWaker(waker);
    const quiet = makeVoiceSeparator({ separate: async () => reply(0.7, 0.1), transcribe: async () => "  ", now: () => 0 });
    quiet.noteWaker(waker);
    expect(await quiet.run(clip, "mixed words")).toMatchObject({ text: "mixed words", used: false, reason: "weak" });
    expect(separator.hasSample()).toBe(true);
  });

  test("a failed call, a missing route and a malformed reply never throw and keep the words", async () => {
    for (const given of [new Error("503"), null, { ...reply(0.7, 0.1), streams: [] } as unknown as SeparateReply]) {
      const { separator } = rig(given);
      separator.noteWaker(waker);
      expect(await separator.run(clip, "mixed words")).toMatchObject({ text: "mixed words", used: false, reason: "unavailable", secondVoice: null });
    }
  });

  test("a clip at the length cap is not separated", async () => {
    const { separator, calls } = rig(reply(0.7, 0.1));
    separator.noteWaker(waker);
    const out = await separator.run(clip, "long line", { atCap: true });
    expect(calls.length).toBe(0);
    expect(out).toMatchObject({ text: "long line", used: false, reason: "too_long" });
  });

  test("it reports whether the other stream held a real second voice", async () => {
    const loud = rig(reply(0.7, 0.1));
    loud.separator.noteWaker(waker);
    expect((await loud.separator.run(clip, "mixed")).secondVoice).toBe(true);
    const empty = rig(reply(0.7, 0.1, { loudB: false }));
    empty.separator.noteWaker(waker);
    expect((await empty.separator.run(clip, "mixed")).secondVoice).toBe(false);
  });

  test("the sample keeps up to three unit vectors, all sent as references, and forget drops them", async () => {
    const { separator, calls } = rig(reply(0.7, 0.1));
    separator.noteWaker([2, 0, 0, 0]);
    separator.noteWaker([2.4, 1.8, 0, 0]);
    await separator.run(clip, "mixed");
    expect(calls[0]!.reference!.map((v) => v.map((n) => Math.round(n * 1000) / 1000))).toEqual([[1, 0, 0, 0], [0.8, 0.6, 0, 0]]);
    for (let i = 0; i < 50; i++) separator.noteWaker([0.8, 0.6, 0, 0]);
    await separator.run(clip, "mixed");
    expect(calls[1]!.reference!.length).toBe(BUSY_ROOM.SAMPLE_ENOUGH);
    separator.forget();
    expect(separator.hasSample()).toBe(false);
  });

  test("a voice that does not match the sample neither joins nor replaces it", async () => {
    const { separator, calls } = rig(reply(0.7, 0.1));
    separator.noteWaker(waker);
    separator.noteWaker([0, 1, 0, 0]);
    separator.noteWaker([BUSY_ROOM.SAME_VOICE_MIN - 0.01, Math.sqrt(1 - (BUSY_ROOM.SAME_VOICE_MIN - 0.01) ** 2), 0, 0]);
    separator.noteWaker([1, 0]);
    await separator.run(clip, "mixed");
    expect(calls[0]!.reference).toEqual([waker]);
  });

  test("the chosen stream must hold enough of the clip", async () => {
    const small = rig(reply(0.8, 0.1, { shareA: BUSY_ROOM.USE_MIN_SHARE - 0.01 }));
    small.separator.noteWaker(waker);
    expect(await small.separator.run(clip, "mixed words")).toMatchObject({ text: "mixed words", used: false, reason: "weak" });
    expect(small.heard).toEqual([]);
    const enough = rig(reply(0.8, 0.1, { shareA: BUSY_ROOM.USE_MIN_SHARE }));
    enough.separator.noteWaker(waker);
    expect((await enough.separator.run(clip, "mixed words")).used).toBe(true);
  });

  test("a second voice is one that holds a real part of the clip, however loud the worker made it", async () => {
    const { separator } = rig(reply(0.7, 0.1, { shareA: 0.95 }));
    separator.noteWaker(waker);
    expect((await separator.run(clip, "mixed")).secondVoice).toBe(false);
  });

  test("a clip is one voice only when the Stack says the other stream holds under a tenth", async () => {
    const asked: unknown[] = [];
    const answer = (share: number) => async (body: { audio_base64: string; reference_embeddings?: number[][] }) => { asked.push(body.reference_embeddings); return reply(null, null, { shareA: 1 - share }); };
    expect(await isOneVoice(clip, answer(BUSY_ROOM.ONE_VOICE_MAX_SHARE - 0.01))).toBe(true);
    expect(await isOneVoice(clip, answer(BUSY_ROOM.ONE_VOICE_MAX_SHARE))).toBe(false);
    expect(await isOneVoice(clip, async () => null)).toBe(false);
    expect(await isOneVoice(clip, async () => { throw new Error("503"); })).toBe(false);
    expect(asked).toEqual([undefined, undefined]);
  });

  test("a transcription that never answers is unavailable, not waited for", async () => {
    const limits = BUSY_ROOM as unknown as { TRANSCRIBE_TIMEOUT_MS: number };
    const saved = limits.TRANSCRIBE_TIMEOUT_MS;
    limits.TRANSCRIBE_TIMEOUT_MS = 50;
    try {
      const stuck = makeVoiceSeparator({ separate: async () => reply(0.7, 0.1), transcribe: () => new Promise<string>(() => undefined), now: () => 0 });
      stuck.noteWaker(waker);
      expect(await stuck.run(clip, "mixed words")).toMatchObject({ text: "mixed words", used: false, reason: "unavailable" });
    } finally { limits.TRANSCRIBE_TIMEOUT_MS = saved; }
  });

  test("a bad embedding is ignored", () => {
    const { separator } = rig(reply(0.7, 0.1));
    separator.noteWaker([]);
    separator.noteWaker([0, 0, 0]);
    separator.noteWaker([Number.NaN, 1]);
    expect(separator.hasSample()).toBe(false);
  });
});
