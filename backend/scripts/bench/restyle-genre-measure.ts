// L4b: restyle genre and tune measurement. Restyles 5 Library songs through the cover route (POST /api/music/jobs/{id}/restyle), waits for
// each to finish, reads the genre check the hub computed with backend/src/lib/music/genreCheck.ts (D4/L4) and writes the table.
//
//   bun run scripts/bench/restyle-genre-measure.ts --plan <plan.json> --dry-run [--out <report.md>]
//   MAIPAI_BENCH_TOKEN=<bearer token> bun run scripts/bench/restyle-genre-measure.ts --plan <plan.json> --base-url http://127.0.0.1:8787 [--out ...]
//
// plan.json: {"samples":[{"jobId":"<Library song job id>","style":"slow reggae","strength":0.7}, ...5 songs]}. A sample may carry "measured"
// ({bpm,key,srcBpm,srcKey}) to score numbers read some other way. Default report: ../data-scratch/reports/restyle-genre-measure.md.
// Run one at a time in a quiet window (each restyle is a real song render). --dry-run sends nothing. Exit: 0 done, 2 bad arguments or setup.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { renderMeasureReport, scoreSample, validatePlan, type CardGenreCheck, type MeasurePlan, type MeasureRow } from "./restyleMeasureScore";

function flag(name: string): string | undefined { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }
const has = (name: string): boolean => process.argv.includes(`--${name}`);
function fail(message: string): never { console.error(message); process.exit(2); }

const planPath = flag("plan") ?? fail("Pass --plan <plan.json> (see the header of this script for its shape).");
const raw: unknown = JSON.parse(readFileSync(planPath, "utf8"));
const check = validatePlan(raw, { allowShort: has("allow-short") });
if (check.errors.length) fail(`The plan is not ready:\n- ${check.errors.join("\n- ")}\nFix these and run again.`);
const plan = raw as MeasurePlan;
const dry = has("dry-run");
const outPath = flag("out") ?? join(process.cwd(), "..", "data-scratch", "reports", "restyle-genre-measure.md");

async function main(): Promise<void> {
  const rows: MeasureRow[] = [];
  if (dry) {
    console.log("DRY RUN (nothing sent).");
    for (const s of plan.samples) { console.log(`POST /api/music/jobs/${s.jobId}/restyle ${JSON.stringify({ style: s.style, ...(s.strength !== undefined ? { strength: s.strength } : {}) })}`); rows.push(scoreSample(s, null)); }
  } else {
    const token = process.env.MAIPAI_BENCH_TOKEN ?? "";
    if (!token) fail("Set MAIPAI_BENCH_TOKEN to a bearer token for the person who owns the songs, then run again.");
    const base = (flag("base-url") ?? "http://127.0.0.1:8787").replace(/\/$/, "");
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) fail("--base-url must be a local hub (for example http://127.0.0.1:8787), never a remote address.");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}. Check the song id and the token.`);
      return (await res.json()) as { id: string; state: string; error_line?: string | null; genre_check?: CardGenreCheck | null };
    };
    for (const s of plan.samples) {
      const started = await call("POST", `/api/music/jobs/${encodeURIComponent(s.jobId)}/restyle`, { style: s.style, ...(s.strength !== undefined ? { strength: s.strength } : {}) });
      let card = started; const deadline = Date.now() + 20 * 60_000;
      while (card.state === "queued" || card.state === "running") {
        if (Date.now() > deadline) throw new Error(`Restyle of ${s.jobId} did not finish in 20 minutes; stop the run and check the Stack.`);
        await Bun.sleep(5000);
        card = await call("GET", `/api/music/jobs/${encodeURIComponent(started.id)}`);
      }
      const row = scoreSample(s, card.state === "done" ? card.genre_check ?? null : null);
      rows.push(card.state === "done" ? row : { ...row, line: `Restyle ${card.state}: ${card.error_line ?? "no reason given"}` });
      console.log(`${s.jobId}: ${card.state}, score ${row.score ?? "not judged"}`);
    }
  }
  const report = renderMeasureReport(rows, { dryRun: dry });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, report);
  console.log(report);
}
main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
