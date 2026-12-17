// PERCEPT-50: how often is a voice linked to the wrong face?
// Run: bun scripts/bench/voiceFaceLink.ts <sightings.jsonl>
// One line per thing heard: {"voice":"v1","speakingFaces":["f1"],"source":"room"|"media"|"call","owner":"f1"}; owner is null for a television.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkedFace, newLinkState, observeSpeech, type SpeechSeen } from "../../backend/src/lib/perception/linkVoiceFace";

export type Labelled = SpeechSeen & { owner: string | null };
const ROOM_NEEDED = 30;

export function measure(rows: Labelled[]): { problem: string | null; links: number; wrong: number } {
  const room = rows.filter((row) => row.source === "room");
  const problem = room.length < ROOM_NEEDED ? `${room.length} room sightings, needs ${ROOM_NEEDED}`
    : new Set(room.map((row) => row.owner).filter(Boolean)).size < 2 ? "needs two people"
    : rows.every((row) => row.source !== "media") ? "needs a television in the room"
    : null;
  let state = newLinkState();
  let links = 0;
  let wrong = 0;
  for (const row of rows) {
    state = observeSpeech(state, row);
    const face = linkedFace(state, row.voice);
    if (face === null) continue;
    links += 1;
    if (face !== row.owner) wrong += 1;
  }
  return { problem, links, wrong };
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path) { console.error("Pass the labelled sightings file."); process.exit(2); }
  const rows = readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Labelled);
  const found = measure(rows);
  if (found.problem) { console.error(`voice and face: ${found.problem}`); process.exit(1); }
  writeFileSync(join(import.meta.dir, "../../docs/reports/voice-face-link-rate.md"), `# Voice to face wrong link rate\n\nMeasured: ${found.wrong} wrong of ${found.links} linked sightings, from ${rows.length} sightings.\n`);
  console.log(`Measured: ${found.wrong} wrong of ${found.links}.`);
}
