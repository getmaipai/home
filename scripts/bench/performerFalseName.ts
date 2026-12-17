#!/usr/bin/env bun
// PERCEPT-28: how often performer recall names someone who is NOT in the cast it was given. Public cast headshots are fetched from Wikimedia
// Commons, turned into face vectors in memory and dropped; no picture, vector or name is written. Each probe face is left out of its own
// gallery, so every name returned is a false one. The hit rate is not measured here (it needs a second picture of each performer).
//   MAIPAI_DATA_DIR=<folder holding vision/models> bun scripts/bench/performerFalseName.ts      record
//   bun scripts/bench/performerFalseName.ts --verify                                            check the recorded run
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { identifyPerformer, PERFORMER_MARGIN, PERFORMER_THRESHOLD } from "../../backend/src/lib/perception/performer";

const REPORT = join(import.meta.dir, "../../docs/reports/performer-false-name-2026-12-17.json");
const TITLES = ["Friends", "The Matrix", "Titanic", "Inception", "Breaking Bad", "The Office", "Forrest Gump", "Jurassic Park"];
const GALLERY = 30;
const MIN_PROBES = 60;
const MAX_FALSE_RATE = 0.02;

interface Report { threshold: number; margin: number; gallery_size: number; probes: number; false_names: number; false_name_rate: number; titles: string[]; hit_rate: null }

if (process.argv.includes("--verify")) {
  const report = JSON.parse(readFileSync(REPORT, "utf8")) as Report;
  if (report.threshold !== PERFORMER_THRESHOLD || report.margin !== PERFORMER_MARGIN) { console.error("The thresholds changed since this run. Run the bench again."); process.exit(1); }
  console.log(`${report.false_names} false names in ${report.probes} probes (${(report.false_name_rate * 100).toFixed(1)}%)`);
  process.exit(report.probes >= MIN_PROBES && report.false_name_rate <= MAX_FALSE_RATE ? 0 : 1);
}

const { castOf, headshot } = await import("../../backend/src/lib/perception/castSource");
const { detectFaces, embedFace } = await import("../../backend/src/lib/pictures/likeness/faces");

const vectors: Float32Array[] = [];
const seenNames = new Set<string>();
for (const title of TITLES) {
  await Bun.sleep(3000);
  let cast: string[] = [];
  try { cast = await castOf(title); } catch (error) { console.log(`${title}: cast not fetched (${(error as Error).message})`); continue; }
  let added = 0;
  for (const name of cast) {
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    await Bun.sleep(1500);
    const picture = await headshot(name);
    if (!picture) continue;
    const faces = await detectFaces(picture);
    // One face only: a group photo would label the wrong person.
    if (faces.ok && faces.value.length === 1) {
      const vector = await embedFace(picture, faces.value[0]!);
      if (vector.ok) { vectors.push(vector.value); added++; }
    }
    picture.fill(0);
  }
  console.log(`${title}: ${cast.length} cast, ${added} faces`);
}
if (vectors.length < MIN_PROBES) { console.error(`Only ${vectors.length} faces; need ${MIN_PROBES}. Check the face models and the network, then run again.`); process.exit(1); }

let falseNames = 0;
for (let probe = 0; probe < vectors.length; probe++) {
  // The gallery is the next GALLERY faces round the list, never the probe itself.
  const gallery = Array.from({ length: Math.min(GALLERY, vectors.length - 1) }, (_, i) => (probe + 1 + i) % vectors.length);
  const named = await identifyPerformer({ face: vectors[probe]!, screen: "media", titleWords: "Film X" }, {
    recall: () => null,
    castOf: async () => gallery.map((i) => String(i)),
    headshot: async (name) => new Uint8Array([Number(name) >> 8, Number(name) & 255]),
    faceOf: async (bytes) => vectors[(bytes[0]! << 8) | bytes[1]!] ?? null,
    remember: () => {},
    maySearch: () => true,
  });
  if (named) falseNames++;
}
const report: Report = { threshold: PERFORMER_THRESHOLD, margin: PERFORMER_MARGIN, gallery_size: Math.min(GALLERY, vectors.length - 1), probes: vectors.length, false_names: falseNames, false_name_rate: falseNames / vectors.length, titles: TITLES, hit_rate: null };
writeFileSync(REPORT, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
