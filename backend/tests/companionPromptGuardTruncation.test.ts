// COMPANION-PROMPT-01 guard 2: a block over its ceiling fails; nothing is sliced.
import { describe, expect, test } from "bun:test";
import { PERSONAS } from "@/lib/persona";
import { BLOCK_CEILING_TOKENS, PREFIX_SANITY_TOKENS, composeCompanionPrompt } from "@/lib/companionPrompt";
import { estimateTokens } from "@/lib/turnMachine/promptModules";

describe("no silent truncation (guard 2)", () => {
  test("every bundled companion fits every ceiling and ends in a finished sentence, never '...'", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice", "written"] as const) {
      const parts = composeCompanionPrompt({ persona, place, bodyClauses: ["You can move your body."] });
      for (const p of parts) {
        expect(estimateTokens(p.text)).toBeLessThanOrEqual(BLOCK_CEILING_TOKENS[p.id] ?? Infinity);
        expect(p.text.endsWith("...")).toBe(false);
      }
      expect(parts.reduce((n, p) => n + estimateTokens(p.text), 0)).toBeLessThanOrEqual(PREFIX_SANITY_TOKENS);
    }
  });
  test("an oversize body block throws and names the block", () => {
    const persona = PERSONAS[0]!;
    expect(() => composeCompanionPrompt({ persona, place: "bot", bodyClauses: ["word ".repeat(2000)] })).toThrow(/"body" block/);
  });
  test("an oversize character block throws instead of being cut", () => {
    const persona = { ...PERSONAS.find((p) => (p.behavior?.length ?? 0) > 0)!, behavior: ["word ".repeat(2000)] };
    expect(() => composeCompanionPrompt({ persona, place: "voice" })).toThrow(/"character" block/);
  });
});
