import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { filterWebVideos } from "@/lib/media/webWatch";

test("every YouTube extra has a verdict and each kept item has a backlog row", () => {
  const root = resolve(import.meta.dir, "../../../");
  const doc = readFileSync(resolve(root, "docs/design/youtube-extras-verdicts-2027-01-01.md"), "utf8");
  const backlog = readFileSync(resolve(root, "docs/BACKLOG.md"), "utf8");
  for (const item of ["cast", "Watch Together", "Family picks", "linear channels", "podcasts from a channel", "study notes", "audio only", "offline ghost cards"]) {
    expect(doc.toLowerCase()).toContain(item.toLowerCase());
  }
  for (const kept of ["cast", "Family picks", "podcasts from a channel", "study notes", "audio only"]) {
    expect(doc.toLowerCase()).toContain(kept.toLowerCase());
    expect(backlog).toContain(`YT-EXTRA-${kept.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "-")}`);
  }
  expect(filterWebVideos({ person: null }, [{ videoId: "fixturevid01", channelId: null, title: "fixture" }])).toEqual([]);
});
