// COMPANION-PROMPT-01 guard 5: every bundled companion renders with its own name, and on spoken places its own behavior and example lines.
import { describe, expect, test } from "bun:test";
import { PERSONAS } from "@/lib/persona";
import { composeCompanionPrompt } from "@/lib/companionPrompt";

describe("every companion renders as itself (guard 5)", () => {
  test("the name is on every place", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice", "written"] as const) {
      const text = composeCompanionPrompt({ persona, place }).map((p) => p.text).join(" ");
      expect(text, `${persona.id} ${place}`).toContain(persona.display_name);
    }
  });
  test("spoken places carry the companion's own behavior and example lines in full", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice"] as const) {
      const text = composeCompanionPrompt({ persona, place }).find((p) => p.id === "character")!.text;
      // The generated prompt leaves out a behavior line that tells the companion to ask, and an example that ends in a question or praises (it teaches a question back); everything else is carried in full.
      const keptBehavior = (persona.behavior ?? []).filter((b) => !/\bask\b/i.test(b));
      const keptExamples = (persona.examples ?? []).filter((e) => !/\?["')\s]*$/.test(e.trim()) && !/\b(?:good|great|fair|excellent) (?:question|point)\b|right track|well done/i.test(e));
      for (const line of keptBehavior.slice(0, 5)) expect(text, `${persona.id} behavior`).toContain(line);
      for (const line of keptExamples.slice(0, 3)) expect(text, `${persona.id} example`).toContain(line);
    }
  });
  test("written chat carries no character prose (rule 14)", () => {
    for (const persona of PERSONAS) {
      const text = composeCompanionPrompt({ persona, place: "written" }).map((p) => p.text).join(" ");
      for (const line of persona.examples ?? []) expect(text).not.toContain(line);
    }
  });
});
