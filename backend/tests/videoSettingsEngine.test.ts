import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

test("Video Settings > Engine lists the video maker's state and the levels it offers, from real data", async () => {
  const { client } = await owner();
  const res = await client.post("/api/plugins/video/data/recipes", { scope: "settings-engine" });
  expect(res.status).toBe(200);
  const rows = await res.json() as Array<{ id: string; title: string; subtitle: string }>;
  expect(rows[0]).toMatchObject({ id: "maker", title: "Video maker" });
  expect(rows.length).toBeGreaterThanOrEqual(2);
  for (const item of rows) expect(item.subtitle.length).toBeGreaterThan(8);
  expect(JSON.stringify(rows)).not.toMatch(/\b(GB|RAM|memory|credits|pack)\b/i);
  const text = readFileSync(new URL("../packages/video/pages/settings.json", import.meta.url), "utf8");
  expect(text).toContain('"scope": "settings-engine"');
});

test("Video Settings > Defaults, Limits and About list real rows, with no resource words", async () => {
  const { client } = await owner();
  const text = readFileSync(new URL("../packages/video/pages/settings.json", import.meta.url), "utf8");
  for (const scope of ["settings-defaults", "settings-limits", "settings-about"]) {
    const rows = await (await client.post("/api/plugins/video/data/recipes", { scope })).json() as Array<{ title: string; subtitle: string }>;
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) expect(row.subtitle.length).toBeGreaterThan(8);
    expect(JSON.stringify(rows)).not.toMatch(/\b(GB|RAM|memory|credits|pack|model)\b/i);
    expect(text).toContain(`"scope": "${scope}"`);
  }
});
