// The podcast episode and music player screens carry Insights and Timeline, and only answer for an item the person may open.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resetDb } from "../../reset-db";
import { household } from "../../fixtures/adultLock";

beforeEach(() => resetDb());

test("both screens have the two tabs", () => {
  for (const file of ["podcasts/pages/episode.json", "audio/pages/play.json"]) {
    const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../packages", file), "utf8")) as { body: Array<{ type: string; tabs?: Array<{ label: string }> }> };
    expect(page.body.find((node) => node.type === "tabs")?.tabs?.map((tab) => tab.label)).toEqual(["Insights", "Timeline"]);
  }
});

test("an item the person cannot open answers nothing, for an adult and a child", async () => {
  const h = await household();
  for (const client of [h.owner, h.child.client]) {
    for (const app of ["podcasts", "audio"]) {
      const res = await client.post(`/api/plugins/${app}/data/up-next`, { scope: "item-insight", kind: "worth", id: "mi_nothing" });
      expect([200, 403]).toContain(res.status);
      if (res.status === 200) expect(await res.json()).toEqual([]);
    }
  }
});
