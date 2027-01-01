import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { serviceWalls } from "@/db/schema";
import { writeYouTubeExport } from "@/lib/media/youtubeExport";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetServiceGateForTests, checkServiceWall, recordServiceWallOutcome } from "@/lib/serviceGate";
import { resetDb } from "../reset-db";
import { household, savedVideo } from "./fixture";

beforeEach(() => { resetDb(); __resetServiceGateForTests(); setHouseholdSettingValue("youtube.enabled", true); });

// Screen time is counted from the item's length; without it the meter guesses from the bytes and counts too little.
test("a saved video keeps the length the Stack reports", async () => {
  const { owner } = await household();
  expect((await savedVideo(owner)).durationS).toBe(45);
});

test("a refusal from another package host never raises the 24 hour block", () => {
  recordServiceWallOutcome("example.com", 403);
  recordServiceWallOutcome("example.com", 429);
  for (let n = 0; n < 3; n++) recordServiceWallOutcome("notyoutube.com", 500);
  expect(db.select().from(serviceWalls).all()).toEqual([]);
  expect(() => checkServiceWall("example.com")).not.toThrow();
});

test("a wall stored earlier for another host no longer refuses it", () => {
  const since = new Date().toISOString();
  db.insert(serviceWalls).values({ id: "wall-000000000001", serviceId: "example.com", exitId: "home", signal: "http_403_fresh_address", since, until: new Date(Date.now() + 3_600_000).toISOString(), createdAt: since, hlc: "0", provenance: "host.fetch" }).run();
  expect(() => checkServiceWall("example.com")).not.toThrow();
});

test("a YouTube host is still blocked after one refusal", () => {
  recordServiceWallOutcome("www.youtube.com", 403);
  expect(() => checkServiceWall("www.youtube.com")).toThrow("paused until");
});

test("an unchanged export is left alone, and a changed or missing file is written again", () => {
  const root = mkdtempSync(join(tmpdir(), "yt-recopy-"));
  try {
    const source = join(root, "source.mp4"); writeFileSync(source, "first bytes");
    const folder = join(root, "library"); mkdirSync(folder);
    const channels = [{ name: "Fixture", videos: [{ id: "fixturevid01", title: "One", publishedAt: "2026-01-05", extension: "mp4", sourcePath: source }] }];
    const files = writeYouTubeExport(folder, channels);
    const paths = [...files, ".maipai-youtube-manifest.json"].map((file) => join(folder, file));
    const video = join(folder, files.find((file) => file.endsWith(".mp4"))!);
    // Every write goes through a rename, so a rewritten file is a new inode.
    const inodes = () => paths.map((path) => statSync(path).ino);
    const before = inodes();
    expect(writeYouTubeExport(folder, channels)).toEqual(files);
    expect(inodes()).toEqual(before);
    writeFileSync(source, "other bytes"); utimesSync(source, new Date(), new Date(Date.now() + 60_000));
    writeYouTubeExport(folder, channels);
    expect(readFileSync(video, "utf8")).toBe("other bytes");
    rmSync(video);
    writeYouTubeExport(folder, channels);
    expect(readFileSync(video, "utf8")).toBe("other bytes");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
