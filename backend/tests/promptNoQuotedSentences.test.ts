// COMPANION-PROMPT-01 machinery rule (owner's lead, 2026-12-25): a small model repeats any whole sentence it is shown in quotes. The 2026-12-25 robot-path bench
// found "I'm just here with you." (quoted in the self-report rule) as the answer to unrelated questions 4 to 18 times in 116 replies, and "I didn't catch anything."
// (quoted in the conduct block) as the answer to "I think the moon landing was faked." So no prompt module may carry a quoted whole sentence the model could say back.
// This walks every bundled companion in both prefixes (legacy parts and generated, written and spoken, bot) and the self-report rule.
import { describe, expect, test } from "bun:test";
import { composeCompanionPrompt } from "@/lib/companionPrompt";
import { legacyStablePrefixParts } from "@/lib/legacyPromptParts";
import { PERSONAS } from "@/lib/persona";
import { SELF_REPORT_RULES } from "@/lib/selfFacts";

/** Quoted pieces of four or more words that are allowed, each with the reason a literal is needed. Fillers and one or two word forms ("honestly,", "yep") are not whole sentences and are not listed. */
const ALLOWED: Record<string, string> = {
  "the current time is 3:45 PM": "a labelled wrong example (never say it this way) next to the spoken form it replaces",
  "the answer to your question is yes": "a labelled wrong example beside the spoken form (a plain yes or nope)",
  "the following items:": "a labelled wrong example: a spoken list is never announced like a printed one",
  "let me know if you need anything else,": "a labelled wrong example: the filler habit the voice card forbids",
  "you've got milk, eggs, and bread": "the spoken form of a list, shown once so a list is not read like a printed one; no companion needs to say it back",
  "it opens at 9": "half of a certain/hedged pair that teaches hedging an unsure fact; said verbatim 0 times in 1041 bench replies",
  "might open at 9": "the hedged half of that pair",
  "probably around seventy, I'd guess": "the spoken form of a hedge on a number, shown once; the bench found it said 0 times in 1041 replies",
};
const wordCount = (s: string): number => s.trim().split(/\s+/).length;

function quoted(text: string): string[] {
  return [...text.matchAll(/["\u201c]([^"\u201d\n]{3,200})["\u201d]/g)].map((m) => m[1]!).filter((q) => wordCount(q) >= 4);
}

describe("no prompt module quotes a whole sentence for the model to say back", () => {
  const texts: { where: string; text: string }[] = [{ where: "self-report-rules", text: SELF_REPORT_RULES }];
  for (const p of PERSONAS) {
    for (const sc of ["spoken", "written"] as const) for (const part of legacyStablePrefixParts(p, sc)) texts.push({ where: `legacy ${p.id} ${sc} ${part.id}`, text: part.text });
    for (const place of ["voice", "bot", "written"] as const) for (const part of composeCompanionPrompt({ persona: p, place })) texts.push({ where: `generated ${p.id} ${place} ${part.id}`, text: part.text });
  }
  test("the walk covers every bundled companion in both prefixes", () => {
    expect(texts.length).toBeGreaterThan(PERSONAS.length * 10);
  });
  test("every quoted piece of four or more words is on the reasoned allow list", () => {
    const stray = new Set<string>();
    for (const { where, text } of texts) for (const q of quoted(text)) if (!(q in ALLOWED)) stray.add(`${q}   [${where}]`);
    expect([...stray]).toEqual([]);
  });
  test("every allow-list entry is still in a prompt (a stale entry is deleted, not kept)", () => {
    const all = texts.map((t) => t.text).join("\n");
    for (const q of Object.keys(ALLOWED)) expect(all.includes(q), q).toBe(true);
  });
  test("the two parroted lines are gone from every prompt", () => {
    const all = texts.map((t) => t.text).join("\n");
    expect(all).not.toContain("just here with you");
    expect(all).not.toContain("catch anything");
    expect(all).not.toContain("I can't see that right now");
  });
});
