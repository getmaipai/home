// OPS-13 part 2: the written and streaming turn routes parse the request extras through lib/turnRequest.ts only; the schemas are defined once.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dir, "../src/routes/turn.ts"), "utf8");

test("routes/turn.ts defines no evidence, present or askAnswer schema of its own", () => {
  expect(src).not.toMatch(/const evidence = z\.object/);
  expect(src).not.toMatch(/const present = z\.array/);
  expect(src).not.toMatch(/const askAnswer = z\.union/);
});
test("both turn routes go through gateTurnRequest, which calls parseTurnExtras and parseSourceDirection once", () => {
  expect(src.match(/gateTurnRequest\(/g)?.length).toBe(2);
  expect(src).not.toMatch(/parseTurnExtras\(|parseSourceDirection\(/);
  const gate = readFileSync(join(import.meta.dir, "../src/lib/turnGate.ts"), "utf8");
  expect(gate.match(/parseTurnExtras\(/g)?.length).toBe(1);
  expect(gate.match(/parseSourceDirection\(/g)?.length).toBe(1);
});
test("no inline source-direction range check remains", () => {
  expect(src).not.toMatch(/body\.source_direction_rad >= 0/);
});
