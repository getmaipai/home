import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { findThing, type Pose } from "../../src/lib/findThing";
import { recognize } from "../../src/lib/perception/recognize";

async function selfTest() {
  const root = mkdtempSync(join(tmpdir(), "find-replay-"));
  try {
    const room = join(root, "tiny"); mkdirSync(room);
    writeFileSync(join(room, "sweep.json"), JSON.stringify([{ file: "0.jpg", pose: { yaw_deg: 0, pitch_deg: 0, body_yaw_deg: 0, settled: true } }]));
    writeFileSync(join(room, "truth.json"), JSON.stringify([{ target: "tv", bearing_deg: 0 }]));
    const pose: Pose = { yaw_deg: 0, pitch_deg: 0, body_yaw_deg: 0, settled: true };
    const result = await findThing("tv", { geometry: { hfov_deg: 100, vfov_deg: 70, yaw_min_deg: -100, yaw_max_deg: 100, pitch_min_deg: -30, pitch_max_deg: 30 }, aim: async () => ({ jpeg: new Uint8Array([1]), pose }), detect: async () => [{ label: "tv", score: .9, box: [.48,.48,.52,.52] }], say: () => {}, shouldStop: () => false, now: Date.now, remembered: () => null });
    if (result.outcome !== "found") throw new Error("self-test score mismatch");
  } finally { rmSync(root, { recursive: true, force: true }); }
}
async function main() {
  if (process.argv.includes("--self-test")) { await selfTest(); console.log("find replay self-test passed"); return; }
  const root = process.argv[2]; if (!root) throw new Error("usage: bun scripts/bench/find-replay.ts <sweeps-folder>");
  const stats = new Map<string, { positives: number; found: number; negatives: number; falseFound: number; stops: number; seconds: number }>(
    ["tune", "score"].map((split) => [split, { positives: 0, found: 0, negatives: 0, falseFound: 0, stops: 0, seconds: 0 }]),
  );
  for (const room of readdirSync(root, { withFileTypes: true }).filter((x) => x.isDirectory())) {
    const dir = join(root, room.name), truth = JSON.parse(readFileSync(join(dir,"truth.json"),"utf8")) as Array<{target:string;bearing_deg:number|null}>;
    const frames = JSON.parse(readFileSync(join(dir,"sweep.json"),"utf8")) as Array<{file:string;pose:Pose}>;
    const roomMetaPath = join(dir, "room.json");
    const split = (roomMetaPath && (() => { try { return JSON.parse(readFileSync(roomMetaPath,"utf8")).split; } catch { return "score"; } })()) === "tune" ? "tune" : "score";
    const summary = stats.get(split)!;
    for (const item of truth) {
      let n = 0, latest: { jpeg: Uint8Array; pose: Pose } | undefined;
      const start = Date.now();
      let sightedBearing: number | null = null;
      const result = await findThing(item.target, {
        geometry: { hfov_deg: 70, vfov_deg: 45, yaw_min_deg: -160, yaw_max_deg: 160, pitch_min_deg: -30, pitch_max_deg: 30 },
        aim: async (request) => {
          const wantedYaw = request.yaw_deg ?? latest?.pose.yaw_deg ?? 0, wantedPitch = request.pitch_deg ?? latest?.pose.pitch_deg ?? 0;
          const frame = frames.reduce((best, candidate) => Math.abs(candidate.pose.yaw_deg - wantedYaw) + Math.abs(candidate.pose.pitch_deg - wantedPitch) < Math.abs(best.pose.yaw_deg - wantedYaw) + Math.abs(best.pose.pitch_deg - wantedPitch) ? candidate : best);
          latest = { jpeg: new Uint8Array(readFileSync(join(dir, frame.file))), pose: frame.pose }; n++; return { jpeg: latest.jpeg, pose: frame.pose };
        },
        detect: async (jpeg) => {
          const result = await recognize({ source_id: "source-robot-find-replay", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: [item.target] } } as never, jpeg, { pose: latest?.pose, geometry: { hfov_deg: 70, vfov_deg: 45, yaw_min_deg: -160, yaw_max_deg: 160, pitch_min_deg: -30, pitch_max_deg: 30 } });
          return result.objects.flatMap((object) => object.box.length === 4 ? [{ label: object.label, score: object.score, box: object.box as [number,number,number,number] }] : []);
        },
        say: () => {}, shouldStop: () => false, now: Date.now, remembered: () => null,
        sighted: (s) => { sightedBearing = s.bearing_deg; },
      });
      summary.stops += n; summary.seconds += (Date.now() - start) / 1000;
      if (item.bearing_deg === null) { summary.negatives++; if (result.outcome === "found") summary.falseFound++; }
      else { summary.positives++; if (result.outcome === "found" && sightedBearing !== null && Math.abs(((sightedBearing - item.bearing_deg + 540) % 360) - 180) <= 8) summary.found++; else if (result.outcome === "found") summary.falseFound++; }
    }
  }
  console.log(JSON.stringify(Object.fromEntries([...stats].map(([split, s]) => [split, {
    found_rate: s.positives ? s.found / s.positives : 0,
    false_found_rate: s.negatives ? s.falseFound / s.negatives : 0,
    stops_per_target: (s.positives + s.negatives) ? s.stops / (s.positives + s.negatives) : 0,
    seconds_per_target: (s.positives + s.negatives) ? s.seconds / (s.positives + s.negatives) : 0,
  }]))));
}
await main();
