import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findPlaceDuplicates, type DuplicatePlaceRow, type DuplicateLandmarkRow } from "@/lib/placeDuplicates";

const places: DuplicatePlaceRow[] = [
  { id: "a", name: "Kitchen", views: [], landmarks: [] },
  { id: "b", name: " kitchen ", views: [], landmarks: [] },
  { id: "c", name: "Bedroom", views: [], landmarks: [] },
];
const landmarks: DuplicateLandmarkRow[] = [
  { placeId: "a", class: "object", label: "TV" },
  { placeId: "a", class: "object", label: "television" },
  { placeId: "a", class: "text", label: "TV" },
  { placeId: "b", class: "object", label: "TV" },
];

afterEach(() => { for (const path of tempPaths.splice(0)) rmSync(path, { recursive: true, force: true }); });
const tempPaths: string[] = [];

test("groups same canonical room names and counts same-class canonical landmarks per place", () => {
  const report = findPlaceDuplicates(places, landmarks);
  expect(report.groups).toEqual([{ placeIds: ["a", "b"], names: ["Kitchen", " kitchen "], reasons: ["same_name"] }]);
  expect(report.objects).toEqual([{ placeId: "a", label: "tv", class: "object", count: 2 }]);
});

test("the report CLI leaves a database file byte-for-byte unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "place-duplicates-")); tempPaths.push(dir);
  const dbPath = join(dir, "hub.db");
  const { Database } = await import("bun:sqlite");
  const db = new Database(dbPath);
  db.exec("CREATE TABLE entities (id TEXT, name TEXT, kind TEXT, place_kind TEXT); CREATE TABLE place_views (place_id TEXT, model_sha256 TEXT, embedding_encrypted TEXT); CREATE TABLE place_landmarks (place_id TEXT, class TEXT, detail_encrypted TEXT); INSERT INTO entities VALUES ('a','Kitchen','place','area');");
  db.close();
  const before = readFileSync(dbPath);
  const proc = Bun.spawnSync(["bun", "run", "scripts/place-duplicates-report.ts", "--db", dbPath], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" });
  expect(proc.exitCode).toBe(0);
  expect(readFileSync(dbPath)).toEqual(before);
});
