// PERCEPT-54: a spoken or typed question about the companion reaches the prompt through the same line as the language line.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultDocsRoot, selfKnowledgeLine } from "@/lib/selfKnowledge";

test("the turn builder asks for the self-knowledge line", () => {
  const source = readFileSync(join(import.meta.dir, "../../src/lib/turnMachine/turnNext.ts"), "utf8");
  expect(source).toContain("liveSelfKnowledgeLine(text, actor, band)");
});

test("Home's real user pages answer what can you do, and keep admin pages from an adult", async () => {
  const deps = { docsRoot: defaultDocsRoot(), householdLocale: "en-US", locales: ["en-US", "es", "pt-BR"], voices: [], robots: [], models: [], switches: {}, secrets: [] };
  const line = await selfKnowledgeLine("what can you do", { band: "adult", admin: false }, deps);
  expect(line).toContain("- ");
  expect(line).not.toMatch(/Backups?:/);
  const langs = await selfKnowledgeLine("what languages do you speak", { band: "adult", admin: false }, deps);
  expect(langs).toContain("Portuguese");
});
