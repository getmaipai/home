import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("no lazy route renders a blank while it loads", () => {
  const source = readFileSync(new URL("./Routes.tsx", import.meta.url), "utf8");
  expect(source.split("<Suspense fallback={null}>").length - 1).toBe(0);
});