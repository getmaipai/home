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
