import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => { __setVideoStatusForTests(undefined); __resetPackageCachesForTests(); });

test("Video Settings, AI and media, AI and models lists the maker the Stack reports and whether it is on this home computer", async () => {
  const { client } = await owner();
  __setVideoStatusForTests({ ...readyVideoStatusForTests(), model: { id: "maker-x", installed: true } } as never);
  const res = await client.post("/api/plugins/video/data/recipes", { scope: "settings-models" });
  expect(res.status).toBe(200);
  const rows = await res.json() as Array<{ id: string; title: string; subtitle: string; badge: string }>;
  expect(rows).toEqual([{ id: "maker-x", title: "maker-x", subtitle: "Ready on this home computer.", badge: "Default" }]);
  __setVideoStatusForTests({ ...readyVideoStatusForTests(), model: { id: "maker-y", installed: false } } as never);
  const again = await (await client.post("/api/plugins/video/data/recipes", { scope: "settings-models" })).json() as Array<{ subtitle: string }>;
  expect(again[0]!.subtitle).toBe("Not on this home computer yet.");
  __setVideoStatusForTests(null);
  expect((await (await client.post("/api/plugins/video/data/recipes", { scope: "settings-models" })).json()) as unknown[]).toEqual([]);
  expect(readFileSync(new URL("../packages/video/pages/settings.json", import.meta.url), "utf8")).toContain('"scope": "settings-models"');
});
