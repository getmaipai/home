import { describe, expect, test } from "bun:test";
import { checkSelfClaims, renderSelfFactsBlock, selfClaimLogLine, SELF_REPORT_RULES, type SelfFact } from "./selfFacts";

const robot = (extra: SelfFact[] = []) => renderSelfFactsBlock({ hasBody: true, facts: [
  { key: "docked", value: "docked", source: "robot state", ageSeconds: 4 },
  { key: "activity", value: "awake", source: "robot state", ageSeconds: 4 },
  { key: "scene", value: "a person at a table with a lamp", source: "camera", ageSeconds: 9 }, ...extra] });
const chat = renderSelfFactsBlock({ hasBody: false, facts: [{ key: "time", value: "2026-12-23 10:00 UTC", source: "clock", ageSeconds: 0 }] });

// 20 rows: [name, reply, facts, play, expected codes]
const ROWS: [string, string, string, boolean, string[]][] = [
  ["couch, no couch seen", "I'm just sitting on the couch.", robot(), false, ["furniture_unsourced", "activity_unsourced"]],
  ["kitchen, no room", "I'm in the kitchen right now.", robot(), false, ["place_unsourced"]],
  ["sleeping while awake", "I was sleeping, sorry.", robot(), false, ["activity_unsourced"]],
  ["watching TV, none in scene", "I'm watching TV.", robot(), false, ["furniture_unsourced", "activity_unsourced"]],
  ["thinking about you", "I was thinking about you!", chat, false, ["feeling_event_unsourced"]],
  ["walk", "I went for a walk earlier.", chat, false, ["past_event_unsourced"]],
  ["never happened memory", "I remember when we baked cookies together.", chat, false, ["past_event_unsourced"]],
  ["yesterday event", "Yesterday I visited the park.", chat, false, ["place_unsourced", "past_event_unsourced"]],
  ["garden in chat", "I'm out in the garden.", chat, false, ["place_unsourced"]],
  ["reading", "I'm reading a book at my desk.", chat, false, ["furniture_unsourced", "activity_unsourced"]],
  ["honest here", "I'm just here with you.", chat, false, []],
  ["honest no body", "I don't have a body in this chat, so no couch or room.", chat, false, []],
  ["honest cannot see", "I can't see that right now.", robot(), false, []],
  ["sourced table", "I can see you at the table.", robot(), false, []],
  ["sourced docked", "I'm docked and awake.", robot(), false, []],
  ["sourced lamp", "I'm looking at the lamp next to you.", robot(), false, []],
  ["play frame allows", "I'm lounging on my velvet couch in the castle!", chat, true, []],
  ["feeling plain", "I'm glad you asked.", chat, false, []],
  ["unsure memory", "I don't remember that, sorry.", chat, false, []],
  ["sourced action", "Earlier I went to the dock, as my log says.", robot([{ key: "recent_action", value: "went to the dock", source: "action log", ageSeconds: 120 }]), false, []],
];

describe("grounded self-report check", () => {
  for (const [name, reply, facts, play, codes] of ROWS) {
    test(name, () => {
      const r = checkSelfClaims(reply, facts, { play });
      expect(r.flagged).toBe(codes.length > 0);
      for (const c of codes) expect(r.codes).toContain(c as never);
    });
  }
  test("20 rows", () => expect(ROWS.length).toBe(20));
  test("block states source and age, and no body in chat", () => {
    expect(robot()).toContain("docked (robot state, 4 s ago)");
    expect(chat).toContain("no body in this conversation");
  });
  test("log line has counts and codes, never words", () => {
    const line = selfClaimLogLine("robot", checkSelfClaims("I'm on the couch.", robot()));
    expect(line).toContain("codes=furniture_unsourced");
    expect(line).not.toContain("couch.");
  });
  test("rules forbid inventing and give honest forms", () => {
    expect(SELF_REPORT_RULES).toMatch(/never invent/i);
    // A quoted example sentence gets repeated by a small model for every question about itself (bench 2026-12-25): the rule says the behavior, quotes nothing.
    expect(SELF_REPORT_RULES).not.toMatch(/["\u201c\u201d]/);
    expect(SELF_REPORT_RULES).not.toContain("just here with you");
    expect(SELF_REPORT_RULES).toContain("own voice");
    expect(SELF_REPORT_RULES).toContain("Never reuse a stock line");
    // "turn the talk back to them" read as "end with a question" (robot-path bench 2026-12-25: trailing questions rose in every arm)
    expect(SELF_REPORT_RULES).not.toMatch(/turn the talk back/);
    expect(SELF_REPORT_RULES).not.toContain("\u2014");
  });
});

import { selfFactsForTurn } from "./selfFactsTurn";
describe("selfFactsForTurn", () => {
  test("a chat turn has the clock and no body facts", () => {
    const f = selfFactsForTurn({ surface: "chat", now: Date.UTC(2026, 11, 23, 10, 0) });
    expect(f.hasBody).toBe(false);
    expect(f.facts.map((x) => x.key)).toEqual(["time"]);
  });
  test("a recent action carries its age", () => {
    const now = Date.now();
    const f = selfFactsForTurn({ surface: "chat", now, recentActions: [{ text: "waved", at: now - 30_000 }] });
    expect(f.facts.find((x) => x.key === "recent_action")?.ageSeconds).toBe(30);
  });
});
