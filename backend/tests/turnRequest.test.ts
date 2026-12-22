// OPS-13 (part 1): one parse of the turn request's shared extras and one source-direction rule, used by both the written and the streaming turn routes.
import { describe, expect, test } from "bun:test";
import { parseTurnExtras, parseSourceDirection } from "@/lib/turnRequest";

describe("parseTurnExtras", () => {
  test("an empty body is fine and carries nothing", () => {
    expect(parseTurnExtras({})).toEqual({ ok: true, value: {} });
  });
  test("null speaker evidence means no evidence, the same as leaving it out", () => {
    expect(parseTurnExtras({ speaker_evidence: null })).toEqual({ ok: true, value: { speaker_evidence: null } });
  });
  test("a valid evidence record and a present list pass through", () => {
    const ev = { person: "person-abc123", basis: "voice", level: "confirmed" } as const;
    const out = parseTurnExtras({ speaker_evidence: ev, present: [ev, { person: null, basis: "unknown", level: "unknown" }] });
    expect(out.ok).toBe(true);
    if (out.ok) { expect(out.value.speaker_evidence).toEqual(ev); expect(out.value.present).toHaveLength(2); }
  });
  test("a bad person id, basis, extra key or level is rejected", () => {
    for (const bad of [{ person: "bob", basis: "voice", level: "confirmed" }, { person: null, basis: "guess", level: "confirmed" }, { person: null, basis: "voice", level: "sure" }, { person: null, basis: "voice", level: "confirmed", extra: 1 }]) {
      expect(parseTurnExtras({ speaker_evidence: bad }).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  test("the three ask_answer forms pass and anything else is rejected", () => {
    expect(parseTurnExtras({ ask_answer: { turn_id: "t1", approved: true } }).ok).toBe(true);
    expect(parseTurnExtras({ ask_answer: { turn_id: "t1", values: { a: "x", b: 2, c: true, d: null } } }).ok).toBe(true);
    expect(parseTurnExtras({ ask_answer: { offer_id: "offer-1", approved: false } }).ok).toBe(true);
    expect(parseTurnExtras({ ask_answer: { turn_id: "t1" } }).ok).toBe(false);
    expect(parseTurnExtras({ ask_answer: { offer_id: "", approved: true } }).ok).toBe(false);
    expect(parseTurnExtras({ ask_answer: { turn_id: "t1", approved: true, surprise: 1 } }).ok).toBe(false);
  });
});

describe("parseSourceDirection", () => {
  test("a finite number from 0 to 2 pi is kept; everything else is undefined", () => {
    expect(parseSourceDirection({ source_direction_rad: 1.5 })).toBe(1.5);
    expect(parseSourceDirection({ source_direction_rad: 0 })).toBe(0);
    expect(parseSourceDirection({ source_direction_rad: 2 * Math.PI })).toBe(2 * Math.PI);
    for (const bad of [-0.1, 7, Number.NaN, Number.POSITIVE_INFINITY, "1", null, undefined]) expect(parseSourceDirection({ source_direction_rad: bad as never })).toBeUndefined();
    expect(parseSourceDirection({})).toBeUndefined();
  });
});
