// YT-EXITS-01: admins are told once when an exit rests or YouTube moves. The Stack is a scripted fetch.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { checkYouTubeExitNotices } from "@/lib/youtubeExitNotice";
import { household } from "./youtube/fixture";

let view: unknown;
const until = "2027-01-02T12:00:00.000Z";
const exits = (homeResting: boolean) => [
  { id: "direct", name: "direct", kind: "home", state: homeResting ? "resting" : "healthy", resting_until: homeResting ? until : null },
  { id: "route_one", name: "one", kind: "vpn", state: "healthy", resting_until: null },
];
const jobs = (youtube: string) => [{ job: "youtube", exit: youtube, strict: false }];
const sent = () => db.select().from(notificationDeliveries).all().map((row) => JSON.stringify(row)).filter((row) => row.includes("youtube.exit"));

beforeEach(() => {
  resetDb(); rmSync(join(dataDir, "youtube-exit-notices.json"), { force: true });
  __setChoicesFetchForTests((async () => Response.json(view)) as never);
});
afterEach(() => __setChoicesFetchForTests(null));

test("a rest and the move it causes are told once, in plain words; a hand change alone is not", async () => {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  view = { exits: exits(false), jobs: jobs("direct") };
  await checkYouTubeExitNotices();
  view = { exits: exits(false), jobs: jobs("one") };
  await checkYouTubeExitNotices();
  expect(sent()).toEqual([]);
  view = { exits: exits(false), jobs: jobs("direct") };
  await checkYouTubeExitNotices();
  view = { exits: exits(true), jobs: jobs("one") };
  await checkYouTubeExitNotices();
  await checkYouTubeExitNotices();
  expect(sent()).toHaveLength(2);
  expect(sent().join(" ")).toContain("watching and searching");
  expect(sent().join(" ")).toContain("moved to one");
  expect(sent().join(" ")).toContain("the home connection is resting");
});

test("a Stack that does not answer is silent", async () => {
  __setChoicesFetchForTests((async () => { throw new Error("offline"); }) as never);
  await checkYouTubeExitNotices();
  expect(sent()).toEqual([]);
});

test("only an admin reads the exit state", async () => {
  view = { exits: [], jobs: [] };
  const people = await household();
  expect((await people.owner.get("/api/connections/stack/youtube/exits")).status).toBe(200);
  for (const who of [people.adult, people.teen, people.child]) expect((await who.client.get("/api/connections/stack/youtube/exits")).status).toBe(403);
});
