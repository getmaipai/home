import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("no lazy route renders a blank while it loads", () => {
  const source = readFileSync(new URL("./Routes.tsx", import.meta.url), "utf8");
  // The guided tour is a floating overlay, not a route: while it loads there is nothing to show, so its Suspense stays empty on purpose.
  expect(source.split("<Suspense fallback={null}>").length - 1 - source.split("<Suspense fallback={null}><Tour").length + 1).toBe(0);
});
