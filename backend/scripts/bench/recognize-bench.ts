// RECOG-07 and the carrier bench: send labeled JPEGs to a running Home's POST /api/perception/recognize and score the answers.
// Run against a dev hub, never the live one:
//   MAIPAI_PERCEPTION_KEY=<a perception API key> bun scripts/bench/recognize-bench.ts --base http://127.0.0.1:8780 --folder <dir> [--mode carriers|latency] [--verify]
// <dir>/labels.json is an array of { file, carrier: "amazon"|"ups"|"fedex"|"usps"|"dhl"|"none" }. No picture is committed or written anywhere.
// carriers --verify: precision of carrier answers at least 0.90 and false carriers on "none" pictures at most 5%.
// latency --verify: median wall time per call under 2500 ms (the design's deadline).
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Label = { file: string; carrier: string };
const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const base = arg("base", "http://127.0.0.1:8780")!;
const folder = arg("folder");
const mode = arg("mode", "carriers");
const verify = process.argv.includes("--verify");
const key = process.env.MAIPAI_PERCEPTION_KEY;
if (!folder || !key) { console.error("Give --folder <dir with labels.json> and set MAIPAI_PERCEPTION_KEY to a perception API key from Settings."); process.exit(2); }
if (/:(3000|8787)\b/.test(base)) { console.error("This bench never runs against the live hub (3000) or the main checkout (8787). Point --base at a dev hub."); process.exit(2); }

const labels = JSON.parse(readFileSync(join(folder, "labels.json"), "utf8")) as Label[];
// One source per picture: the Stack's look takes at most 12 pictures a minute from one source, and a bench is not one camera.
// A fresh tag per run, so the 90 second same-picture cache never answers for a picture this run has not sent.
const runTag = Date.now().toString(36);
const requestFor = (file: string) => JSON.stringify({ source_id: `source-bench-${runTag}-${file.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "")}`, media: { kind: "inline" }, context: { surface: "agent", asker_id: null, learn: false, want: ["carriers", "packages", "vehicles", "people"], deadline_ms: 15000 } });

async function ask(file: string): Promise<{ carriers: { brand: string }[]; ms: number; tiers: unknown }> {
  const form = new FormData();
  form.set("request", requestFor(file));
  form.set("picture", new Blob([readFileSync(join(folder!, file))], { type: "image/jpeg" }), file);
  const started = performance.now();
  const res = await fetch(`${base}/api/perception/recognize`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form });
  const ms = performance.now() - started;
  if (!res.ok) throw new Error(`${file}: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { carriers?: { brand: string }[]; tiers?: unknown };
  return { carriers: body.carriers ?? [], ms, tiers: body.tiers };
}

const rows: { file: string; truth: string; said: string[]; ms: number }[] = [];
for (const label of labels) {
  try { const r = await ask(label.file); rows.push({ file: label.file, truth: label.carrier, said: [...new Set(r.carriers.map((c) => c.brand))], ms: r.ms }); }
  catch (error) { console.error((error as Error).message); }
}
const times = rows.map((r) => r.ms).sort((a, b) => a - b);
const median = times.length ? times[Math.floor(times.length / 2)]! : NaN;
const answered = rows.filter((r) => r.said.length > 0);
const right = answered.filter((r) => r.said.length === 1 && r.said[0] === r.truth).length;
const nones = rows.filter((r) => r.truth === "none");
const falseCarrier = nones.filter((r) => r.said.length > 0).length;
const branded = rows.filter((r) => r.truth !== "none");
const found = branded.filter((r) => r.said.includes(r.truth)).length;
const report = {
  pictures: rows.length, median_ms: Math.round(median), p90_ms: Math.round(times[Math.floor(times.length * 0.9)] ?? NaN),
  carrier_precision: answered.length ? +(right / answered.length).toFixed(3) : null,
  carrier_recall: branded.length ? +(found / branded.length).toFixed(3) : null,
  false_carrier_rate: nones.length ? +(falseCarrier / nones.length).toFixed(3) : null,
  misses: rows.filter((r) => r.truth !== "none" && !r.said.includes(r.truth)).map((r) => `${r.file}: said ${r.said.join("+") || "nothing"}`),
  false_alarms: rows.filter((r) => r.truth === "none" && r.said.length).map((r) => `${r.file}: said ${r.said.join("+")}`),
};
console.log(JSON.stringify(report, null, 2));
if (verify) {
  const ok = mode === "latency" ? median < 2500 : (report.carrier_precision ?? 0) >= 0.9 && (report.false_carrier_rate ?? 1) <= 0.05;
  process.exit(ok ? 0 : 1);
}
