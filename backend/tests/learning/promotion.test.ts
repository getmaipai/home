// CL-PROMO-01: statuses come from rules in code, from evidence alone.
import { describe, expect, test } from "bun:test";
import { weightFor } from "@/lib/learning/confidence";
import { blockUntil, evaluate, mayDeriveFrom, mayInfer, mayRelearn, originOf, settle } from "@/lib/learning/promotion";
import type { Evidence } from "@/lib/learning/types";

const o = (at: string, enc: string, x: Partial<Evidence> = {}): Evidence => { const e: Evidence = { source_id: `s${at}${enc}${Math.random()}`, source_person_id: null, kind: "observation", observed_at: at, modality: "speech_language", encounter_id: enc, identity_level: "two_signal", score: 0.93, duration_s: 20, ...x }; return { ...e, weight: weightFor(e) }; };
const lang = (evidence: Evidence[], extra = {}) => ({ fact_type: "language" as const, belief_status: null, blocked_until: null, evidence, ...extra });

describe("language", () => {
  const day1 = [o("2026-12-24T19:10:05Z", "e1"), o("2026-12-24T19:11:00Z", "e1"), o("2026-12-24T19:11:30Z", "e1")];
  test("day 1: one group is seen_once, a passed prediction makes it candidate", () => {
    expect(evaluate(lang(day1), "2026-12-24T19:12:00Z").status).toBe("seen_once");
    const pred = o("2026-12-24T19:12:00Z", "e1", { kind: "prediction_passed", modality: null });
    const v = evaluate(lang([...day1, pred]), "2026-12-24T19:12:00Z");
    expect(v.status).toBe("candidate");
    expect(v.confidence).toBeCloseTo(0.82, 2);
  });
  test("day 3 with 20 s or more confirms at that moment; under 20 s does not", () => {
    const pred = o("2026-12-24T19:12:00Z", "e1", { kind: "prediction_passed", modality: null });
    const short = [...day1, pred, o("2026-12-26T08:30:02Z", "e3", { duration_s: 12 })];
    expect(evaluate(lang(short), "2026-12-26T08:31:00Z").status).toBe("candidate");
    const long = [...short, o("2026-12-26T08:31:00Z", "e3", { duration_s: 10 })];
    const v = evaluate(lang(long), "2026-12-26T08:31:00Z");
    expect(v.status).toBe("confirmed");
    expect(v.origin).toBe("observed");
  });
  test("speech heard from a playback source writes no evidence, so nothing is promoted", () => {
    expect(evaluate(lang([]), "2026-12-24T19:12:00Z").status).toBe("seen_once");
  });
});

describe("told, names, blocks", () => {
  const toldSelf: Evidence = { source_id: "turn", source_person_id: "person-lucia1", kind: "initial_assertion", observed_at: "2026-12-24T10:00:00Z", told: "self", encounter_id: "e1" };
  test("a name told by the speaker confirms at once and its origin is told_self", () => {
    const f = { fact_type: "name" as const, belief_status: null, blocked_until: null, evidence: [{ ...toldSelf, weight: weightFor(toldSelf) }] };
    expect(evaluate(f, "2026-12-24T10:00:01Z").status).toBe("confirmed");
    expect(originOf(f.evidence)).toBe("told_self");
  });
  test("a name seen on a shirt or screen is never confirmed", () => {
    const seen = o("2026-12-24T10:00:00Z", "e1", { modality: "vision_text" });
    expect(evaluate({ fact_type: "name", belief_status: null, blocked_until: null, evidence: [seen, o("2026-12-25T10:00:00Z", "e2", { modality: "vision_text" })] }, "2026-12-25T10:00:00Z").status).not.toBe("confirmed");
  });
  test("a doubtful told taste is not confirmed", () => {
    const joke: Evidence = { ...toldSelf, doubtful: true }; joke.weight = weightFor(joke);
    expect(evaluate({ fact_type: "taste", belief_status: null, blocked_until: null, evidence: [joke] }, "2026-12-24T10:00:01Z").status).toBe("seen_once");
  });
  test("kinship is told only: observed closeness never confirms a relationship", () => {
    const ev = ["24", "25", "26", "27"].map((d) => o(`2026-12-${d}T10:00:00Z`, `e${d}`, { modality: "vision_activity", duration_s: 900 }));
    expect(evaluate({ fact_type: "relationship", belief_status: null, blocked_until: null, evidence: ev }, "2026-12-27T10:00:00Z").status).not.toBe("confirmed");
  });
  test("that is wrong: contradicted, blocked 180 days, observation cannot relearn, the person can", () => {
    const now = "2026-12-24T10:00:00Z";
    const until = blockUntil(now);
    expect(Math.round((Date.parse(until) - Date.parse(now)) / 86_400_000)).toBe(180);
    expect(evaluate({ fact_type: "hobby", belief_status: "contradicted", blocked_until: until, evidence: [] }, now).status).toBe("contradicted");
    expect(mayRelearn({ blocked_until: until }, "2027-03-01T00:00:00Z", "observed")).toBe(false);
    expect(mayRelearn({ blocked_until: until }, "2027-03-01T00:00:00Z", "told")).toBe(true);
    expect(mayRelearn({ blocked_until: until }, "2027-07-01T00:00:00Z", "observed")).toBe(true);
  });
  test("never-inferred kinds and inference drift", () => {
    for (const k of ["health", "religion", "politics", "sexuality", "ethnicity", "money", "pregnancy", "age", "mood"]) expect(mayInfer(k)).toBe(false);
    expect(mayInfer("hobby")).toBe(true);
    expect(mayDeriveFrom({ belief_status: "candidate" })).toBe(false);
    expect(mayDeriveFrom({ belief_status: "confirmed" })).toBe(true);
  });
});

describe("settle", () => {
  test("seen_once with no second group is deleted after 30 days", () => {
    const f = { fact_type: "language" as const, belief_status: "seen_once" as const, blocked_until: null, evidence: [o("2026-11-01T10:00:00Z", "e1")] };
    expect(settle(f, "2026-12-05T10:00:00Z", "2026-11-01T10:00:00Z").delete).toBe(true);
    expect(settle(f, "2026-11-20T10:00:00Z", "2026-11-01T10:00:00Z").delete).toBe(false);
  });
});
