import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// ASM-01 one door: model-facing text enters the chat turn through turnMachine/messages.ts and the modules in promptModules.ts.
// This ratchet counts the message literals that still sit outside it. A count may only go down; a new file or a higher count fails.
// When you remove one, lower its number here; to add prompt text, register a module instead.
const ROOT = join(import.meta.dir, "../src/lib/turnMachine");
const DOOR = new Set(["messages.ts", "promptModules.ts", "promptBudget.ts"]);
const BASELINE: Record<string, number> = {
  "researchPipeline.ts": 2, "bareCompare.ts": 2, "pageNotes.ts": 1, "backbone.ts": 1, "entityPin.ts": 1,
  "nodes/model.ts": 14, "nodes/context.ts": 2, "nodes/answer.ts": 1,
};
const MESSAGE_LITERAL = /role: "(?:system|user)"(?: as const)?, content:/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith(".ts") && !full.endsWith(".test.ts") ? [full] : [];
  });
}

describe("one door for prompt text (ASM-01)", () => {
  test("no turn file outside the assembler adds a message literal", () => {
    const found: Record<string, number> = {};
    for (const file of files(ROOT)) {
      const rel = relative(ROOT, file);
      if (DOOR.has(rel)) continue;
      const count = (readFileSync(file, "utf8").match(MESSAGE_LITERAL) ?? []).length;
      if (count > 0) found[rel] = count;
    }
    for (const [rel, count] of Object.entries(found)) expect(count).toBeLessThanOrEqual(BASELINE[rel] ?? 0);
  });
});
