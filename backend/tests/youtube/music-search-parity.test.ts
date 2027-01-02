import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../packages/audio/pages/search.json"), "utf8")) as { body: unknown[] };
const visit = (value: unknown, found: Record<string, unknown>[] = []): Record<string, unknown>[] => {
  if (Array.isArray(value)) value.forEach((item) => visit(item, found));
  else if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    if (row.type === "media_shelf") found.push(row);
    Object.values(row).forEach((item) => visit(item, found));
  }
  return found;
};

test("online music search shelves use the submitted q for typed searches and deep links", () => {
  const online = visit(page.body).filter((shelf) => String(shelf.heading).startsWith("YouTube Music"));
  expect(online.length).toBeGreaterThan(0);
  for (const shelf of online) expect((shelf.bind as { params: Record<string, unknown> }).params.query).toBe("$state.q");
});

test("the local library empty message cannot contradict online music results", () => {
  const localSongs = visit(page.body).find((shelf) => shelf.heading === "Songs");
  expect(localSongs).toBeDefined();
  expect(localSongs?.empty_state).toBeUndefined();
});
