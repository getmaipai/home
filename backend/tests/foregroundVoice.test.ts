// A voice in front of a voice that never stops (lib/foregroundVoice.ts): levels only.
import { expect, test } from "bun:test";
import { ForegroundVoice } from "@/lib/foregroundVoice";

const RATE = 16000;
const FRAME = 320; // 20 ms
/** Feeds `seconds` of voiced sound at one level; returns how many of its frames were counted as silence. */
function feed(voice: ForegroundVoice, level: number, seconds: number, line: { samples: number }): number {
  let released = 0;
  for (let i = 0; i < (seconds * RATE) / FRAME; i += 1) { if (voice.frame(level, FRAME, true, line.samples)) released += 1; line.samples += FRAME; }
  return released;
}

test("a television alone: nothing is counted as silence and no foreground voice is found", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  expect(feed(voice, 0.05, 6, line)).toBe(0);
  expect(feed(voice, 0.06, 2, line)).toBe(0); // a louder passage, not a second voice
  expect(voice.startInLine()).toBeNull();
});

test("a person over the television: their voice is found, and when they stop the television counts as silence", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 5, line);
  const began = line.samples;
  expect(feed(voice, 0.12, 2, line)).toBe(0); // the person speaks: all of it is voice
  const start = voice.startInLine();
  expect(start).not.toBeNull();
  expect(Math.abs(start! - began)).toBeLessThan(0.3 * RATE); // found within a third of a second of where they began
  const after = feed(voice, 0.05, 1.5, line); // the television goes on
  expect(after).toBeGreaterThan((0.8 * RATE) / FRAME); // silence from about half a second after the person stopped
});

test("the person pauses and goes on: the second part is voice again", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 5, line);
  feed(voice, 0.12, 1, line);
  feed(voice, 0.05, 0.8, line);
  expect(feed(voice, 0.12, 1, line)).toBeLessThan(8); // at most the first frames while the level rises
});

test("just after a wake with no background learned: the line's own level stands in, and the television after the person counts as silence", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  voice.wake();
  expect(feed(voice, 0.12, 2, line)).toBe(0); // "Hey Rivet, what is two plus two", said at once
  const stopped = line.samples;
  expect(feed(voice, 0.05, 1.5, line)).toBeGreaterThan((0.9 * RATE) / FRAME);
  expect(voice.startInLine()).toBe(0);
  expect(Math.abs(voice.endInLine()! - stopped)).toBeLessThan(0.2 * RATE); // where the person really stopped
});

// Spoken replay, 2027-01-02 (34a6d558f0): after the first answer the follow-up came back as television text. The level rule for the first
// line after a wake had stayed on for later lines, and a television line it had marked was decoded from its start.
test("after the woken line is over, a follow-up over the television is found against the background, from where it began", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  voice.wake();
  feed(voice, 0.12, 2, line); feed(voice, 0.05, 1, line);
  voice.lineEnded();
  for (let i = 0; i < (3 * RATE) / FRAME; i += 1) voice.frame(0, FRAME, false, 0); // the answer plays: the robot sends silence
  const tv = { samples: 0 };
  expect(feed(voice, 0.05, 2, tv)).toBe(0); feed(voice, 0.02, 0.6, tv); feed(voice, 0.05, 6, tv); // television, with a quiet stretch in it
  expect(voice.startInLine()).toBeNull();
  const began = tv.samples;
  feed(voice, 0.12, 1.5, tv); // "and what is three plus three"
  expect(Math.abs(voice.startInLine()! - began)).toBeLessThan(0.3 * RATE);
  expect(feed(voice, 0.05, 1.2, tv)).toBeGreaterThan((0.6 * RATE) / FRAME);
});

// Spoken replay, 2027-01-02 (432a1338af): a wake in the middle of a television line kept the television's words from before the wake.
test("a wake in the middle of a line, before a background is known: the request starts at the wake", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 1, line); // one second of television: too little to be a background
  feed(voice, 0.12, 0.8, line); // "Hey Rivet"
  const woke = line.samples;
  voice.wake(line.samples);
  feed(voice, 0.12, 1.5, line); // the request
  const stopped = line.samples;
  expect(feed(voice, 0.05, 1.2, line)).toBeGreaterThan((0.6 * RATE) / FRAME);
  expect(voice.startInLine()).toBe(woke); // the person went on after the wake: the request starts there and the call is left out
  expect(Math.abs(voice.endInLine()! - stopped)).toBeLessThan(0.2 * RATE);
});

test("a wake in the middle of a television line, with a background known: the television's words before the call are left out", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 6, line); // a long television line, no voice above it
  voice.wake(line.samples);
  expect(voice.startInLine()).toBe(line.samples - 1.5 * RATE);
  const began = line.samples;
  feed(voice, 0.12, 1.5, line); // the request
  expect(Math.abs(voice.startInLine()! - began)).toBeLessThan(0.3 * RATE);
});

test("a wake in a line with nothing said after it: the line is the call and keeps its lead, so it is read as the call", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 3, line); feed(voice, 0.12, 1, line); // television, then "Hey Rivet"
  const woke = line.samples;
  voice.wake(line.samples);
  feed(voice, 0.05, 0.3, line); // the line ends a moment later
  expect(voice.startInLine()).toBeLessThanOrEqual(woke - 1 * RATE);
});

test("with no wake and no background, the same sound is never cut", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.12, 2, line);
  expect(feed(voice, 0.05, 1.5, line)).toBe(0);
});

test("a quiet room: a loud call and then a normal voice is one line, though the person spoke a while ago", () => {
  const voice = new ForegroundVoice(RATE);
  const earlier = { samples: 0 };
  feed(voice, 0.05, 3, earlier); // their last line
  voice.lineEnded();
  for (let i = 0; i < (10 * RATE) / FRAME; i += 1) voice.frame(0, FRAME, false, 0); // ten seconds of quiet
  const line = { samples: 0 };
  expect(feed(voice, 0.12, 0.8, line)).toBe(0); // "HEY RIVET"
  expect(feed(voice, 0.05, 2, line)).toBe(0); // "what is the weather", at their usual level
  expect(voice.startInLine()).toBeNull();
});

test("a quiet room: a person who starts softly and gets louder is never cut, because there was no background speech", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  expect(feed(voice, 0.04, 0.6, line)).toBe(0);
  expect(feed(voice, 0.12, 1.2, line)).toBe(0);
  expect(feed(voice, 0.04, 1, line)).toBe(0);
  expect(voice.startInLine()).toBeNull();
});

test("the next line starts with no foreground voice, and keeps the background it learned", () => {
  const voice = new ForegroundVoice(RATE); const line = { samples: 0 };
  feed(voice, 0.05, 5, line); feed(voice, 0.12, 1, line);
  voice.lineEnded();
  const next = { samples: 0 };
  expect(feed(voice, 0.05, 1, next)).toBe(0);
  expect(voice.startInLine()).toBeNull();
  feed(voice, 0.12, 1, next);
  expect(voice.startInLine()).not.toBeNull();
});

// Spoken replay, 2027-01-02 (b571c318ea): inside an open floor short television fragments were answered, and the robot's own answers kept it
// from hearing the person. A line that holds only the television's level is marked, so the floor can set it aside.
const quiet = (voice: ForegroundVoice, seconds: number): void => { for (let i = 0; i < (seconds * RATE) / FRAME; i += 1) voice.frame(0, FRAME, false, 0); };

test("a television that never stops is remembered through the robot's answer: its next fragment is background only, a person above it is not", () => {
  const voice = new ForegroundVoice(RATE);
  const tv = { samples: 0 }; feed(voice, 0.05, 8, tv); voice.lineEnded();
  quiet(voice, 4); // the robot answers: its microphone is silent
  const fragment = { samples: 0 }; feed(voice, 0.05, 1.5, fragment);
  expect(voice.backgroundOnly()).toBe(true);
  voice.lineEnded(); quiet(voice, 1);
  const person = { samples: 0 }; feed(voice, 0.05, 0.5, person); const began = person.samples; feed(voice, 0.12, 1.5, person);
  expect(voice.backgroundOnly()).toBe(false);
  expect(Math.abs(voice.startInLine()! - began)).toBeLessThan(0.3 * RATE);
});

test("a quiet room: a person's long line never makes their next line background only", () => {
  const voice = new ForegroundVoice(RATE);
  const first = { samples: 0 }; feed(voice, 0.08, 5, first);
  expect(voice.backgroundOnly()).toBe(false);
  voice.lineEnded(); quiet(voice, 3);
  const next = { samples: 0 }; feed(voice, 0.07, 2, next);
  expect(voice.backgroundOnly()).toBe(false);
  voice.lineEnded(); quiet(voice, 1);
  const long = { samples: 0 }; feed(voice, 0.07, 9, long); // nine seconds without a breath: still not marked, it was learned during the line
  expect(voice.backgroundOnly()).toBe(false);
});

test("a woken line over a television teaches its level: the television going on after the person is the background", () => {
  const voice = new ForegroundVoice(RATE);
  voice.wake();
  const line = { samples: 0 }; feed(voice, 0.12, 2, line); feed(voice, 0.05, 1.3, line); // the line ends three quarters of a second after the sound fell
  expect(voice.backgroundOnly()).toBe(false); // the line the person woke the robot for
  voice.lineEnded();
  const after = { samples: 0 }; feed(voice, 0.05, 1.2, after); voice.lineEnded();
  quiet(voice, 3);
  const fragment = { samples: 0 }; feed(voice, 0.05, 1.5, fragment);
  expect(voice.backgroundOnly()).toBe(true);
  voice.lineEnded(); quiet(voice, 1);
  const person = { samples: 0 }; feed(voice, 0.12, 1.5, person);
  expect(voice.backgroundOnly()).toBe(false);
});

test("a person who only trails off after a wake teaches no background", () => {
  const voice = new ForegroundVoice(RATE);
  voice.wake();
  const line = { samples: 0 }; feed(voice, 0.12, 2, line); feed(voice, 0.05, 1.3, line); // the line ends three quarters of a second after the sound fell
  voice.lineEnded(); quiet(voice, 4);
  const next = { samples: 0 }; feed(voice, 0.06, 2, next);
  expect(voice.backgroundOnly()).toBe(false);
});
