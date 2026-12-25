import { describe, expect, test } from "bun:test";
import { composeCompanionPrompt } from "@/lib/companionPrompt";
import { PERSONAS } from "@/lib/persona";

const persona = PERSONAS.find((p) => p.id !== "default") ?? PERSONAS[0]!;
const ids = (place: "bot" | "voice" | "written", bodyClauses?: string[]) => composeCompanionPrompt({ persona, place, bodyClauses }).map((p) => p.id);

describe("composeCompanionPrompt (COMPANION-PROMPT-01)", () => {
  test("a bot gets identity, suffix, character, conduct, surface and body, in that order", () => {
    expect(ids("bot", ["You have a body in this room."])).toEqual(["identity", "surface-suffix", "character", "conduct", "surface", "body"]);
  });
  test("a voice companion has no body block, even when clauses are passed", () => {
    expect(ids("voice", ["You have a body in this room."])).toEqual(["identity", "surface-suffix", "character", "conduct", "surface"]);
  });
  test("the identity line names the companion and never says AI assistant", () => {
    for (const place of ["bot", "voice", "written"] as const) {
      const identity = composeCompanionPrompt({ persona, place }).find((p) => p.id === "identity")!.text;
      expect(identity).toContain(persona.display_name);
      expect(identity).not.toMatch(/AI assistant|self-hosted/i);
    }
  });
  test("written chat carries no conduct, surface, character or body block", () => {
    const written = ids("written", ["x"]);
    for (const id of ["conduct", "surface", "character", "body"]) expect(written).not.toContain(id);
  });
});
