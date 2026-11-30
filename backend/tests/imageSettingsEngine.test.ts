import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PageNodeSchema } from "@/kit/schema/types";
import { appRouteAllowed, getAppPage } from "@/lib/apps";
import { imageAppData } from "@/lib/imageApp";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __resetPackageCachesForTests());

test("Image Settings > Engine lists the picture maker's state and each level with its usual time, from real data", async () => {
  const { row } = await owner();
  expect(appRouteAllowed(row, "image", "data", "settings-engine")).toBe(true);
  const rows = imageAppData(row, "settings-engine", {}) as Array<{ id: string; title: string; subtitle: string }>;
  expect(rows.map((item) => item.id)).toEqual(["maker", "standard", "boost", "max"]);
  expect(rows.map((item) => item.title)).toEqual(["Picture maker", "Standard", "Boost", "Max"]);
  for (const item of rows) expect(item.subtitle.length).toBeGreaterThan(8);
  expect(JSON.stringify(rows)).not.toMatch(/\b(GB|RAM|memory|credits|pack)\b/i);
  const page = getAppPage(row, "image", "settings");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
  const text = readFileSync(new URL("../packages/image/pages/settings.json", import.meta.url), "utf8");
  expect(text).toContain('"path": "settings-engine"');
});
