// PERCEPT-35, rules I11 and I17: unprompted remarks start only from allowed kinds of evidence, within the manners counters.
import { expect, test } from "bun:test";
import { mayRemark, newRemarkState, noteRemark, REMARK_LIMITS, type RemarkContext, type RemarkKind } from "@/lib/perception/interactive";

const T0 = new Date(2026, 9, 16, 9, 0, 0).getTime();
const MIN = 60_000;
const calm: RemarkContext = { level: "some", mediaPlaying: false, inCall: false, othersPresent: false };

/** A day of observations, one every ten minutes, remarking whenever allowed. */
function replay(kinds: RemarkKind[], context: RemarkContext): RemarkKind[] {
  let state = newRemarkState();
  const said: RemarkKind[] = [];
  for (let i = 0; i < 72; i++) {
    const kind = kinds[i % kinds.length]!;
    const now = T0 + i * 10 * MIN;
    if (mayRemark(state, kind, context, now)) { said.push(kind); state = noteRemark(state, now); }
  }
  return said;
}

test("nothing over media or a call", () => {
  expect(replay(["pet", "new_object"], { ...calm, mediaPlaying: true })).toEqual([]);
  expect(replay(["pet", "new_object"], { ...calm, inCall: true })).toEqual([]);
});

test("never about a person's body or anything private", () => {
  expect(replay(["body", "appearance", "private_screen", "printed_mail", "document"], calm)).toEqual([]);
  expect(replay(["body", "private_screen", "document"], { ...calm, othersPresent: true })).toEqual([]);
});

test("at most the set count, spaced out, and none when the companion does not remark", () => {
  expect(replay(["pet"], calm)).toHaveLength(REMARK_LIMITS.some.perDay);
  expect(replay(["pet"], { ...calm, level: "rare" })).toHaveLength(REMARK_LIMITS.rare.perDay);
  expect(replay(["pet"], { ...calm, level: "none" })).toEqual([]);
  let state = noteRemark(newRemarkState(), T0);
  expect(mayRemark(state, "pet", calm, T0 + REMARK_LIMITS.some.gapMs - 1)).toBe(false);
  expect(mayRemark(state, "pet", calm, T0 + REMARK_LIMITS.some.gapMs)).toBe(true);
});

test("the count starts again the next day", () => {
  let state = newRemarkState();
  for (let i = 0; i < REMARK_LIMITS.rare.perDay; i++) state = noteRemark(state, T0 + i * REMARK_LIMITS.rare.gapMs);
  const rare: RemarkContext = { ...calm, level: "rare" };
  expect(mayRemark(state, "pet", rare, T0 + 12 * 60 * MIN)).toBe(false);
  expect(mayRemark(state, "pet", rare, T0 + 24 * 60 * MIN)).toBe(true);
});
