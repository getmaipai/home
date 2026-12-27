import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PageNodeSchema } from "@/kit/schema/types";
import { appRouteAllowed, getAppPage } from "@/lib/apps";
import { imageAppData } from "@/lib/imageApp";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { __setPictureStatusForTests } from "@/lib/pictures/ready";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => { __setPictureStatusForTests(undefined); __resetPackageCachesForTests(); });

test("Image Settings, AI and media, AI and models lists the makers the Stack reports, with whether each is on this home computer", async () => {
  const { row } = await owner();
  expect(appRouteAllowed(row, "image", "data", "settings-models")).toBe(true);
  __setPictureStatusForTests({ state: "idle", phase: null, available: true, reason: null, default_model: "m1", models: [{ id: "m1", label: "Maker One", installed: true, default: true }, { id: "m2", installed: false }], loras_supported: false, edit: { generative: false, masked: false }, limits: {} } as never);
  const rows = imageAppData(row, "settings-models", {}) as Array<{ id: string; title: string; subtitle: string; badge: string }>;
  expect(rows.map((item) => [item.id, item.title])).toEqual([["m1", "Maker One"], ["m2", "m2"]]);
  expect(rows[0]!.badge).toBe("Default");
  expect(rows[0]!.subtitle).toBe("Ready on this home computer.");
  expect(rows[1]!.subtitle).toBe("Not on this home computer yet.");
  __setPictureStatusForTests(null);
  expect(imageAppData(row, "settings-models", {})).toEqual([]);
  const page = getAppPage(row, "image", "settings");
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(PageNodeSchema.safeParse(page.value).success).toBe(true);
  expect(readFileSync(new URL("../packages/image/pages/settings.json", import.meta.url), "utf8")).toContain('"path": "settings-models"');
});
