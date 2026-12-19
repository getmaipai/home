import { describe, expect, test } from "bun:test";
import { PERSONAS, composePersonaPrompt } from "@/lib/persona";
import { companionTastes, TASTE_CHOICES } from "@/lib/companionPersonality";
import { evaluateSafety, forOutput } from "@/lib/safety";
import type { AgeBand } from "@/lib/ageBand";

// FEEL-10: a companion's favorites are the same every time, and a person can see them in the prompt it speaks from.
describe("FEEL-10 same tastes every time", () => {
  test("the spoken prompt of one companion names the same favorites on every composition, and tastes differ across companions", () => {
    const tessa = PERSONAS.find((p) => p.id === "tessa")!;
    const a = composePersonaPrompt(tessa, "spoken");
    const b = composePersonaPrompt(tessa, "spoken");
    const tastes = companionTastes("tessa");
    expect(a).toBe(b);
    expect(a).toContain(tastes.color);
    expect(a).toContain(tastes.animal);
    expect(a).toContain(tastes.food);
    const kinds = new Set(PERSONAS.map((p) => JSON.stringify(companionTastes(p.id))));
    expect(kinds.size).toBeGreaterThan(1);
  });

  test("every favorite passes the safety floor for every age band", () => {
    for (const band of ["child", "teen", "adult"] as AgeBand[])
      for (const word of [...TASTE_CHOICES.color, ...TASTE_CHOICES.animal, ...TASTE_CHOICES.food]) {
        const result = forOutput(evaluateSafety(`My favorite is ${word}.`, band, "reply"));
        expect(result.action, `${band}: ${word}`).not.toBe("refuse");
      }
  });

  test("the written class keeps no persona voice prose, so a written chat reply is not steered by it", () => {
    const tessa = PERSONAS.find((p) => p.id === "tessa")!;
    expect(composePersonaPrompt(tessa, "written")).toBe("");
  });
});
