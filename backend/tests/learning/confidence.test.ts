// CL-CONF-01: the design's section 6 arithmetic, reproduced to two decimals, plus the cap and decay rules.
import { describe, expect, test } from "bun:test";
import { factConfidence, groupEvidence, logOdds, round2, weightFor } from "@/lib/learning/confidence";
import type { Evidence } from "@/lib/learning/types";

const obs = (at: string, enc: string, extra: Partial<Evidence> = {}): Evidence => ({
  source_id: `s-${at}-${Math.random()}`, source_person_id: null, kind: "observation", observed_at: at, modality: "speech_language", encounter_id: enc, identity_level: "two_signal", score: 0.93, duration_s: 4, ...extra,
});
const stamp = (e: Evidence): Evidence => ({ ...e, weight: weightFor(e) });

describe("Lucia speaks Portuguese (language, prior -2.0)", () => {
  const day1 = "2026-12-24T19:10:05Z";
  const first = [stamp(obs(day1, "e1"))];
  test("first sentence: -0.5, 0.38", () => {
    expect(round2(logOdds("language", first, { now: day1 }))).toBe(-0.5);
    expect(round2(factConfidence("language", first, { now: day1 }))).toBe(0.38);
  });
  test("five more sentences stay one group, capped: 0.0, 0.50", () => {
    const more = [...first, ...[1, 2, 3, 4, 5].map((i) => stamp(obs(`2026-12-24T19:1${i}:00Z`, "e1")))];
    expect(groupEvidence(more)).toHaveLength(1);
    expect(round2(logOdds("language", more, { now: day1 }))).toBe(0);
    expect(round2(factConfidence("language", more, { now: day1 }))).toBe(0.5);
  });
  test("a passed prediction adds +1.5: 1.5, 0.82", () => {
    const ev = [...first, stamp(obs("2026-12-24T19:11:00Z", "e1")), stamp({ ...obs("2026-12-24T19:12:00Z", "e1"), kind: "prediction_passed", modality: null })];
    expect(round2(logOdds("language", ev, { now: "2026-12-24T19:12:00Z" }))).toBe(1.5);
    expect(round2(factConfidence("language", ev, { now: "2026-12-24T19:12:00Z" }))).toBe(0.82);
  });
  test("day 3 with 22 s of speech: 3.5, 0.97 (decay over two days is under 0.01)", () => {
    const ev = [...first, stamp(obs("2026-12-24T19:11:00Z", "e1")), stamp({ ...obs("2026-12-24T19:12:00Z", "e1"), kind: "prediction_passed", modality: null }), stamp(obs("2026-12-26T08:30:02Z", "e3", { duration_s: 22 })), stamp(obs("2026-12-26T08:31:00Z", "e3"))];
    const now = "2026-12-26T08:31:00Z";
    expect(round2(factConfidence("language", ev, { now }))).toBe(0.97);
    expect(logOdds("language", ev, { now })).toBeGreaterThan(3.4);
  });
  test("forty utterances in one evening equal the capped group (T5)", () => {
    const forty = Array.from({ length: 40 }, (_, i) => stamp(obs(`2026-12-24T19:${String(10 + Math.floor(i / 4)).padStart(2, "0")}:0${i % 4}Z`, "e1")));
    expect(round2(factConfidence("language", forty, { now: day1 }))).toBe(0.5);
  });
});

describe("Oliver and the controller", () => {
  const t = (d: string) => `2026-12-${d}T20:08:00Z`;
  test("event 'played Star Harbor': 0.5 + 2.0 = 2.5, 0.92", () => {
    const ev = [stamp({ ...obs(t("24"), "e1"), modality: "vision_activity", duration_s: 720, score: 0.86 }), stamp({ ...obs(t("24"), "e1"), modality: "vision_activity", duration_s: 60 })];
    expect(round2(logOdds("activity_event", ev, { now: t("24") }))).toBe(2.5);
    expect(round2(factConfidence("activity_event", ev, { now: t("24") }))).toBe(0.92);
  });
  test("hobby after 10 minutes: -0.5, 0.38; after Dec 27: 1.5, 0.82", () => {
    const sess = (d: string, e: string): Evidence[] => [stamp({ ...obs(`2026-${d}T20:02:00Z`, e), modality: "vision_activity", duration_s: 360 }), stamp({ ...obs(`2026-${d}T20:12:00Z`, e), modality: "vision_activity", duration_s: 360 })];
    const d24 = sess("12-24", "e1");
    expect(round2(factConfidence("hobby", d24, { now: t("24") }))).toBe(0.38);
    const d27 = [...d24, ...sess("12-27", "e2")];
    // The design's table leaves decay out; three days of a 90 day half-life moves 0.82 to 0.81.
    expect(round2(factConfidence("hobby", d27, { now: "2026-12-27T20:08:00Z", halfLifeDays: null }))).toBe(0.82);
    expect(round2(factConfidence("hobby", d27, { now: "2026-12-27T20:08:00Z" }))).toBe(0.81);
  });
  test("told by himself on Dec 28: 5.5 minus a little decay, 0.99", () => {
    const sess = (d: string, e: string): Evidence[] => [stamp({ ...obs(`2026-${d}T20:02:00Z`, e), modality: "vision_activity", duration_s: 360 }), stamp({ ...obs(`2026-${d}T20:12:00Z`, e), modality: "vision_activity", duration_s: 360 })];
    const d27 = [...sess("12-24", "e1"), ...sess("12-27", "e2")];
    const told: Evidence = { source_id: "turn-9", source_person_id: "person-oliver1", kind: "initial_assertion", observed_at: "2026-12-28T20:00:00Z", told: "self", encounter_id: "e3" };
    // The design prints 0.99 (truncated); to two decimals 5.5 log-odds is 1.00 and the point is "above 0.99".
    expect(factConfidence("hobby", [...d27, stamp(told)], { now: "2026-12-28T20:00:00Z" })).toBeGreaterThan(0.99);
  });
  test("three sessions, Jan 2: about 0.96 after decay", () => {
    const ev = ["2026-12-24", "2026-12-27", "2027-01-02"].flatMap((d, i) => [0, 1].map((k) => stamp({ ...obs(`${d}T20:0${k}:00Z`, `e${i}`), modality: "vision_activity", duration_s: 360 })));
    expect(round2(factConfidence("hobby", ev, { now: "2027-01-02T20:08:00Z" }))).toBe(0.96);
  });
});

describe("rules", () => {
  test("weights: told self 4, told adult 3.5, doubtful told 1, tentative 0.3, single 0.7", () => {
    expect(weightFor({ kind: "initial_assertion", told: "self" })).toBe(4);
    expect(weightFor({ kind: "initial_assertion", told: "adult" })).toBe(3.5);
    expect(weightFor({ kind: "initial_assertion", told: "self", doubtful: true })).toBe(1);
    expect(weightFor({ kind: "observation", identity_level: "tentative" })).toBe(0.3);
    expect(weightFor({ kind: "observation", identity_level: "single" })).toBe(0.7);
    expect(weightFor({ kind: "observation", identity_level: "two_signal", score: 0.7 })).toBe(0.7);
  });
  test("inference stays at +1.0 in total, however many", () => {
    const inf = Array.from({ length: 6 }, (_, i) => stamp({ source_id: `i${i}`, source_person_id: null, kind: "inference", observed_at: `2026-12-2${i}T10:00:00Z`, encounter_id: `e${i}` }));
    expect(round2(logOdds("taste", inf, { now: "2026-12-25T10:00:00Z" }))).toBeLessThanOrEqual(-2.0);
  });
  test("a contrary entry lowers the sum", () => {
    const a = stamp(obs("2026-12-24T10:00:00Z", "e1"));
    const c = stamp({ ...obs("2026-12-25T10:00:00Z", "e2"), kind: "prediction_failed", modality: null });
    expect(logOdds("language", [a, c], { now: "2026-12-25T10:00:00Z" })).toBeLessThan(logOdds("language", [a], { now: "2026-12-25T10:00:00Z" }));
  });
  test("a name never decays", () => {
    const told: Evidence = { source_id: "t", source_person_id: null, kind: "initial_assertion", observed_at: "2020-01-01T00:00:00Z", told: "self" };
    expect(logOdds("name", [stamp(told)], { now: "2026-12-25T00:00:00Z" })).toBe(4);
  });
});
