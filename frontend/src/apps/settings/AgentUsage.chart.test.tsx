import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("the usage chart fills its card and uses the UI face for its label", () => {
  const source = readFileSync(new URL("./AgentUsage.tsx", import.meta.url), "utf8");
  const chart = source.split("<Chart ")[1]?.split("/>")[0] ?? "";
  expect(chart).toContain('width="fill"');
  expect(chart).toContain('labelFace="ui"');
});
