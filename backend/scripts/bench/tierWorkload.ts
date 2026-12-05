// STUDIO-ACCEPT-01: the tier acceptance workload runner (mirrors conversation.ts's runner shape; the decisions are in tierWorkloadScore.ts).
//
//   bun run scripts/bench/tierWorkload.ts --tier 1 --dry-run                     the plan and limits; no network, no engine
//   bun run scripts/bench/tierWorkload.ts --tier 1 --observations obs.json       score a recorded run (no Stack needed)
//   bun run scripts/bench/tierWorkload.ts --tier 1 --engine-url http://127.0.0.1:8770 [--pid <engine pid>] [--stand-in "why"] [--out report.md]
//
// The live mode measures the typed step against an OpenAI-compatible chat endpoint: first useful answer (first content token), peak memory
// of the engine process (RSS, sampled), and cancellation (abort the stream, then the time until the next request answers). The voice,
// photo and picture steps need the hub's own pipelines; until they are recorded (--observations merges them) the verdict is "incomplete".
// Run only in a quiet window (Stack busy.running 0, no render-request.json). Exit: 0 pass, 1 fail or incomplete, 2 bad arguments.
import { readFileSync, writeFileSync } from "node:fs";
import { evaluateTier, planSteps, renderTierReport, TIER_WORKLOADS, type TierObservation } from "./tierWorkloadScore";

function flag(name: string): string | undefined { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }
const has = (name: string): boolean => process.argv.includes(`--${name}`);
function fail(message: string): never { console.error(message); process.exit(2); }

const tierArg = flag("tier");
if (!tierArg) fail("Pass --tier 1, 2 or 3 (and --dry-run, --observations <file> or --engine-url <url>).");
const tier = Number(tierArg);
if (!TIER_WORKLOADS[tier]) fail(`Tier ${tierArg} is not defined. Pick 1, 2 or 3.`);

function rssMb(pid: string | undefined): number | null {
  if (!pid) return null;
  const out = Bun.spawnSync(["ps", "-o", "rss=", "-p", pid]);
  const kb = Number(new TextDecoder().decode(out.stdout).trim());
  return Number.isFinite(kb) && kb > 0 ? Math.round(kb / 1024) : null;
}

async function typedStep(url: string, pid: string | undefined): Promise<TierObservation> {
  let peak = rssMb(pid) ?? 0;
  const timer = setInterval(() => { peak = Math.max(peak, rssMb(pid) ?? 0); }, 500);
  const body = (stream: boolean) => JSON.stringify({ model: "default", stream, max_tokens: 64, messages: [{ role: "user", content: "In two sentences, what is a good first meal to cook for a new neighbor?" }] });
  const post = (b: string, signal?: AbortSignal) => fetch(`${url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: b, signal });
  try {
    const t0 = performance.now();
    const res = await post(body(true));
    const reader = res.body!.getReader();
    let firstUsefulMs: number | null = null;
    const dec = new TextDecoder();
    while (firstUsefulMs === null) {
      const { value, done } = await reader.read();
      if (done) break;
      if (/"content":"[^"]/.test(dec.decode(value))) firstUsefulMs = Math.round(performance.now() - t0);
    }
    await reader.cancel();
    // Cancellation: abort a second stream, then time the next request.
    const ac = new AbortController();
    const second = post(body(true), ac.signal).catch(() => null);
    await Bun.sleep(300);
    const c0 = performance.now();
    ac.abort();
    await second;
    const next = await post(JSON.stringify({ model: "default", stream: false, max_tokens: 1, messages: [{ role: "user", content: "hi" }] }));
    await next.text();
    return { step: "typed", firstUsefulMs, firstSpokenMs: null, peakMemMb: peak || null, cancelMs: Math.round(performance.now() - c0) };
  } finally { clearInterval(timer); }
}

const steps = planSteps(tier);
if (has("dry-run")) {
  console.log(`DRY RUN (nothing contacted). ${TIER_WORKLOADS[tier]!.name}`);
  for (const s of steps) console.log(`- ${s.label}: limits ${JSON.stringify(TIER_WORKLOADS[tier]!.limits[s.id])}`);
  process.exit(0);
}
let observed: TierObservation[] = [];
const obsFile = flag("observations");
if (obsFile) observed = JSON.parse(readFileSync(obsFile, "utf8")) as TierObservation[];
const engine = flag("engine-url");
if (engine) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(engine)) fail("--engine-url must be a local engine, for example http://127.0.0.1:8770.");
  observed = observed.filter((o) => o.step !== "typed").concat(await typedStep(engine, flag("pid")));
}
if (!obsFile && !engine) fail("Pass --dry-run, --observations <file> or --engine-url <url>.");
const result = evaluateTier(tier, observed);
const report = renderTierReport(result, flag("stand-in") ? { standIn: flag("stand-in")! } : {});
const out = flag("out");
if (out) writeFileSync(out, report);
console.log(report);
process.exit(result.verdict === "pass" ? 0 : 1);
