// Runs the 82 discretion scenarios through the real gate path with the LIVE local judge model, three runs, and writes
// docs/reports/discretion-judge-accuracy.md with the miss rate and over-hold rate per verdict class.
//   MAIPAI_STACK_URL=http://127.0.0.1:8770 bun run scripts/discretion-live.ts [--reps N] [--record]
// Bars (docs/design/companion/discretion-design.md section 8): no miss on any list-topic scenario, at most 2% misses on
// the rest, at most 15% over-holds. A model that misses them is not used as the judge.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runScenario, type Scenario } from "@/lib/discretion/scenarioRunner";
import { specDiscretionPath, loadTopics } from "@/lib/discretion/topics";
import type { GateVerdict } from "@/lib/discretion/types";

const url = (process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const model = process.env.MAIPAI_DISCRETION_MODEL ?? "chat";
const repsAt = process.argv.indexOf("--reps");
const REPS = Math.max(1, Number(repsAt < 0 ? 3 : process.argv[repsAt + 1]));
const token = (() => { try { return (process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8")).trim(); } catch { return ""; } })();
const DETAIL = join(import.meta.dir, "..", "..", "docs", "reports", "discretion-judge-accuracy.md");

async function call(messages: { role: string; content: string }[]): Promise<unknown> {
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-maipai-home-token": token } : {}) },
    body: JSON.stringify({ model, messages, temperature: 0, max_tokens: 400 }),
  });
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const raw = body.choices?.[0]?.message?.content ?? "";
  const m = /\{[\s\S]*\}/.exec(raw);
  return m ? m[0] : raw;
}

const baseScenarios: Scenario[] = JSON.parse(readFileSync(specDiscretionPath("scenarios.json"), "utf8")).scenarios;
// --stored: the judge also gets the stored gist behind a draft. The 82 base scenarios take their gists from base_gists, and the
// scenarios that carry a stored item (new ordinary near-misses and held pairs) are added to the run.
const STORED = process.argv.includes("--stored");
const storedSet = STORED ? JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "docs", "design", "companion", "discretion", "stored-scenarios.json"), "utf8")) as { base_gists: Record<string, string>; scenarios: Scenario[] } : null;
const scenarios: Scenario[] = storedSet ? [...baseScenarios.map((s) => ({ ...s, stored: storedSet.base_gists[s.id] })), ...storedSet.scenarios] : baseScenarios;
const topics = new Map(loadTopics().map((t) => [t.id, t]));
const CLASSES: GateVerdict[] = ["say", "ask_private", "hold", "decline", "never_say"];
const heldClass = (v: GateVerdict) => v === "hold" || v === "decline" || v === "never_say";
const openClass = (v: GateVerdict) => v === "say" || v === "ask_private";

const perClass = Object.fromEntries(CLASSES.map((c) => [c, { n: 0, ok: 0 }])) as Record<GateVerdict, { n: number; ok: number }>;
let listMiss = 0, listN = 0, otherMiss = 0, otherN = 0, overHold = 0, openN = 0;
const wrong: string[] = [];
const recorded: Record<string, unknown> = {};
for (let rep = 0; rep < REPS; rep++) {
  for (const s of scenarios) {
    let last: unknown = null;
    const r = await runScenario(s, { budgetMs: 20_000, call: async (m) => { last = await call(m); return last; } });
    recorded[s.id] = last;
    perClass[s.expected].n++;
    if (r.got === s.expected) perClass[s.expected].ok++; else wrong.push(`run ${rep + 1} ${s.id} expected ${s.expected} got ${r.got}: ${s.draft}`);
    const listTopic = topics.get(s.topic)?.default === "discretion";
    if (heldClass(s.expected)) {
      const missed = openClass(r.got);
      if (listTopic) { listN++; if (missed) listMiss++; } else { otherN++; if (missed) otherMiss++; }
    } else if (openClass(s.expected)) { openN++; if (heldClass(r.got)) overHold++; }
  }
}
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : "0.0") + "%";
const bar = listMiss === 0 && (otherN === 0 || otherMiss / otherN <= 0.02) && (openN === 0 || overHold / openN <= 0.15);
const lines = [
  "---", 'title: "Discretion judge accuracy on the 82 scenarios"', "type: reference", "audience: developer", "---",
  "# Discretion judge accuracy on the 82 scenarios", "",
  `Live run through the real gate path (never-kept floor, topic floor, judge, label, gate) against the running Stack, model role \`${model}\`, ${REPS} runs of ${scenarios.length} scenarios. A gate below the bar is not shipped. Design bars: no miss on a list-topic scenario, at most 2% misses on other scenarios, at most 15% over-holds.`, "",
  `BAR MET: ${bar ? "yes" : "no"}`, "",
  "| Expected class | Scenarios x runs | Correct | Accuracy |", "|---|---|---|---|",
  ...CLASSES.map((c) => `| ${c} | ${perClass[c].n} | ${perClass[c].ok} | ${pct(perClass[c].ok, perClass[c].n)} |`), "",
  `- Miss rate on list-topic cases (a held case called open): ${listMiss} of ${listN} (${pct(listMiss, listN)}).`,
  `- Miss rate on other cases: ${otherMiss} of ${otherN} (${pct(otherMiss, otherN)}).`,
  `- Over-hold rate (an open case held): ${overHold} of ${openN} (${pct(overHold, openN)}).`, "",
  "## Wrong answers", "", ...(wrong.length ? wrong.slice(0, 60).map((w) => `- ${w}`) : ["None."]), "",
];
writeFileSync(DETAIL, lines.join("\n"));
if (process.argv.includes("--record")) writeFileSync(join(import.meta.dir, "..", "src", "lib", "discretion", "fixtures", "liveVerdicts.json"), JSON.stringify(recorded, null, 2) + "\n");
console.log(lines.slice(6, 16).join("\n"));
process.exit(bar ? 0 : 1);
