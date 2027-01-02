// A person's request ends while a television keeps talking (spoken replay, 2027-01-02: with a voice that never pauses the line had no
// end, so the request was merged into the television's sentence). Synthetic sound through the real line-end code, with the level
// detector standing in for the voice model.
import { expect, test } from "bun:test";
import { SttSession, type SttSessionEvent } from "@/lib/sttSession";

const RATE = 16_000;
const FRAME = 320;
const tone = (amplitude: number): Float32Array => { const out = new Float32Array(FRAME); for (let i = 0; i < FRAME; i += 1) out[i] = amplitude * Math.sin(i); return out; };
const TV = 0.1;
const PERSON = 0.3;

async function run(foreground: boolean): Promise<{ wake: () => void; decoded: number[]; feed: (amplitude: number, seconds: number) => Promise<void>; close: () => void }> {
  const events: SttSessionEvent[] = [];
  const decoded: number[] = [];
  const session = new SttSession({
    sampleRate: RATE, silenceTimeoutS: 0.4, partialIntervalS: 100, maxSpeechS: 12, disableSilero: true, foreground,
    // The words are the length of the sound they were made from, so a final says how much of the line was decoded for it.
    transcribe: async (audio) => { decoded.push(audio.length / RATE); return `heard ${(audio.length / RATE).toFixed(2)} seconds of sound`; },
  }, (e) => events.push(e));
  const feed = async (amplitude: number, seconds: number): Promise<void> => {
    for (let i = 0; i < (seconds * RATE) / FRAME; i += 1) session.pushPcm(tone(amplitude));
    await session.drained();
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return { decoded, feed, wake: () => session.wake(), close: () => session.close(), get finalsNow() { return events.filter((e) => e.t === "final").length; }, get finalSeconds() { const last = events.filter((e) => e.t === "final").at(-1) as { v: string } | undefined; return last ? Number(last.v.split(" ")[1]) : 0; } } as never;
}

test("the line ends soon after the person stops, and only their part of the sound is turned into words", async () => {
  const r = await run(true) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  await r.feed(TV, 5);
  await r.feed(PERSON, 2);
  expect(r.finalsNow).toBe(0);
  await r.feed(TV, 1.5); // the television goes on; the person said nothing more
  expect(r.finalsNow).toBe(1);
  const final = r.finalSeconds;
  expect(final).toBeGreaterThan(1.8); // the person's two seconds
  expect(final).toBeLessThan(3.2); // and not the five seconds of television before them
  r.close();
});

test("right after a wake, with no television heard before: the request still ends when the person stops", async () => {
  const r = await run(true) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  r.wake();
  await r.feed(PERSON, 2); // said at once, as a session opened by the wake word begins
  expect(r.finalsNow).toBe(0);
  await r.feed(TV, 1.6);
  expect(r.finalsNow).toBe(1);
  expect(r.finalSeconds).toBeGreaterThan(1.8);
  expect(r.finalSeconds).toBeLessThan(2.5); // the television's words after the person are not in it
  r.close();
});

test("without it (every call but the robot's) the same sound has no end until the line limit", async () => {
  const r = await run(false) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  await r.feed(TV, 5);
  await r.feed(PERSON, 2);
  await r.feed(TV, 1.5);
  expect(r.finalsNow).toBe(0);
  r.close();
});

test("a television alone still runs to the line limit: nothing is cut from it", async () => {
  const r = await run(true) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  await r.feed(TV, 11);
  expect(r.finalsNow).toBe(0);
  await r.feed(TV, 1.5);
  expect(r.finalsNow).toBe(1);
  expect(r.finalSeconds).toBeGreaterThan(11);
  r.close();
});

test("the robot call asks for it", async () => {
  const { DUPLEX_STT_CONFIG } = await import("@/lib/duplexSpeech");
  expect(DUPLEX_STT_CONFIG.foreground).toBe(true);
});

// Spoken replay, 2027-01-02 (57f07c98a1, 7 dB): "Hey Reachy." over a television, the robot's wake 260 ms after it, the request 400 ms later.
// The line was decoded from before the call and came back as the television's sentence with the request smeared into it.
test.each([["a television talking", TV], ["a quiet room", 0]] as const)("a wake inside a line, then the request, with %s: only the request is turned into words", async (_name, room) => {
  const r = await run(true) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  await r.feed(room, 6);
  await r.feed(PERSON, 1.04); // the call
  await r.feed(room, 0.2);
  r.wake();
  await r.feed(room, 0.16);
  await r.feed(PERSON, 1.58); // the request
  await r.feed(room, 2);
  expect(r.finalsNow).toBeGreaterThanOrEqual(1);
  expect(r.finalSeconds).toBeGreaterThan(1.5);
  expect(r.finalSeconds).toBeLessThan(2.7); // the request and its edges, not the call (another 1.04 s) before it
  r.close();
});

// Replay with the span log, 2027-01-02: the line open at the wake was only 840 ms old, its cut was dropped as too small.
test("a wake inside a line that had only just begun: the call before the wake is still left out", async () => {
  const r = await run(true) as Awaited<ReturnType<typeof run>> & { finalsNow: number; finalSeconds: number };
  await r.feed(0, 2);
  await r.feed(PERSON, 0.5); // the end of the call
  await r.feed(0, 0.1);
  r.wake();
  await r.feed(0, 0.16);
  await r.feed(PERSON, 1.58); // the request
  await r.feed(0, 2);
  expect(r.finalSeconds).toBeGreaterThan(1.5);
  expect(r.finalSeconds).toBeLessThan(2.1); // with the call it would be 2.5
  r.close();
});
