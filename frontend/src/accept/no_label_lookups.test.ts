import { expect, test } from "bun:test";
import { Glob } from "bun";

// The visible label is translated, so a lookup by its words breaks in Spanish and Portuguese. Find controls by data-slot or data-marker.
test("no source file selects an element by its aria-label", async () => {
  const offenders: string[] = [];
  const root = new URL("..", import.meta.url).pathname;
  for await (const path of new Glob("**/*.{ts,tsx}").scan({ cwd: root })) {
    if (/\.test\.|^accept\//.test(path)) continue;
    const text = await Bun.file(root + path).text();
    text.split("\n").forEach((line, index) => {
      if (/(querySelector(All)?|closest|matches)\(\s*(['"`]).*\[aria-label[*^$]?=/.test(line)) offenders.push(`${path}:${index + 1}`);
    });
  }
  expect(offenders).toEqual([]);
});
