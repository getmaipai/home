import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeYouTubeExport } from "@/lib/media/youtubeExport";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";
import { household, savedVideo } from "./fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

// Screen time is counted from the item's length; without it the meter guesses from the bytes and counts too little.
test("a saved video keeps the length the Stack reports", async () => {
  const { owner } = await household();
  expect((await savedVideo(owner)).durationS).toBe(45);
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
