// I10: a waiting approval, question or look is drawn with the kit's attention tone; a settled one is not.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("waiting cards pass tone=attention to the kit", () => {
  const source = readFileSync(join(import.meta.dir, "..", "apps/code/CodeThread.tsx"), "utf8");
  expect(source).toContain('answered === undefined ? { tone: "attention" as const }');
  expect(source).toContain('done ? {} : { tone: "attention" as const }');
  expect(source).toContain('status === "pending" ? { tone: "attention" as const }');
});
