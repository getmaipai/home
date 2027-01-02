// YTPORT-11: background checks and downloads run only in the chosen hours; a person's own tap still runs at once.
import { beforeEach, expect, test } from "bun:test";
import { insideDownloadWindow as insideSaveWindow } from "@/lib/media/downloads";
import { resetDb } from "../../reset-db";
import { household } from "../browseFixtures";

beforeEach(() => resetDb());
const at = (hour: number) => new Date(2027, 0, 2, hour, 30);

test("any time is the default; night runs 22:00 to 06:00, early 00:00 to 06:00, day 08:00 to 18:00", async () => {
  const { owner, child } = await household();
  const choose = (hours: string) => owner.post("/api/plugins/video/follows/window", { hours });
  expect((await child.client.post("/api/plugins/video/follows/window", { hours: "day" })).status).toBe(403);
  expect(insideSaveWindow(at(14))).toBe(true);
  for (const [window, inside, outside] of [["night", [22, 23, 0, 5], [6, 12, 21]], ["early", [0, 5], [6, 23]], ["day", [8, 17], [7, 18]]] as const) {
    expect((await choose(window)).status).toBe(200);
    for (const hour of inside) expect(`${window} ${hour} ${insideSaveWindow(at(hour))}`).toBe(`${window} ${hour} true`);
    for (const hour of outside) expect(`${window} ${hour} ${insideSaveWindow(at(hour))}`).toBe(`${window} ${hour} false`);
  }
});
