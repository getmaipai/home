// TWO-DOC-01: can the household model compare two 40-page documents and name what changed? The pair has 10 planted differences;
// each repeat asks for the differences as a JSON list and scores found, missed and invented. Never beside a gate.
//   MAIPAI_LLAMA_SERVER_URL=<engine> MAIPAI_REPLAY_MODEL_ID=<model id> bun run scripts/bench/two-doc-compare-01.ts [--reps N] [--sectioned]
// --sectioned compares page group by page group (4 groups of 10 pages) and merges, the fallback the plan builds only if the whole-document run misses the bar.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuseIfGateRunning } from "./liveHubQuiet";
import { buildPair } from "./twoDocFixture";
import { BAR, meetsBar, scoreReport } from "./twoDocScore";

const OUT_DIR = process.env.MAIPAI_KS_OUT ?? join(process.cwd(), "..", "data-scratch", "two-doc-compare-01");
const repsAt = process.argv.indexOf("--reps");
const REPS = Math.max(1, Number(repsAt < 0 ? 3 : process.argv[repsAt + 1]));
const SECTIONED = process.argv.includes("--sectioned");

refuseIfGateRunning("two-doc-compare-01");
const chatUrl = process.env.MAIPAI_LLAMA_SERVER_URL?.replace(/\/$/, "");
const modelId = process.env.MAIPAI_REPLAY_MODEL_ID;
if (!chatUrl || !modelId) {
  console.error("two-doc-compare-01 refused: set MAIPAI_LLAMA_SERVER_URL to a running engine and MAIPAI_REPLAY_MODEL_ID to its model id.");
  process.exit(2);
}
const token = (() => {
  try { return (process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8")).trim(); } catch { return ""; }
})();

const INSTRUCTION = `Compare Document A and Document B. They are two versions of the same agreement. List every place where they differ in content: a changed number, date, name, place or term, a clause that is in one and not the other. Ignore identical text.
Answer with only a JSON array of short strings, one per difference, each naming what changed and from what to what.`;

async function ask(a: string, b: string): Promise<string[]> {
  const res = await fetch(`${chatUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-maipai-home-token": token } : {}) },
    body: JSON.stringify({ model: modelId, temperature: 0, messages: [{ role: "user", content: `${INSTRUCTION}\n\n=== Document A ===\n${a}\n\n=== Document B ===\n${b}` }] }),
  });
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content ?? "";
  const match = /\[[\s\S]*\]/.exec(text);
  try { const list = JSON.parse(match ? match[0] : "[]") as unknown; return Array.isArray(list) ? list.map(String) : []; } catch { return []; }
}

const { a, b, planted } = buildPair();
const pagesA = a.split("\n\f\n");
const pagesB = b.split("\n\f\n");
const rows: unknown[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  const lines: string[] = [];
  if (SECTIONED) {
    for (let from = 0; from < 40; from += 10) lines.push(...(await ask(pagesA.slice(from, from + 10).join("\n\f\n"), pagesB.slice(from, from + 10).join("\n\f\n"))));
  } else {
    lines.push(...(await ask(a, b)));
  }
  const score = scoreReport(lines, planted);
  rows.push({ rep, mode: SECTIONED ? "sectioned" : "whole", ...score, meetsBar: meetsBar(score), reported: lines });
  console.log(`rep ${rep}: found ${score.found.length}/10, invented ${score.invented.length}, bar ${meetsBar(score) ? "met" : "missed"}`);
}
mkdirSync(OUT_DIR, { recursive: true });
const name = SECTIONED ? "sectioned" : "whole";
writeFileSync(join(OUT_DIR, `${name}.json`), JSON.stringify({ model: modelId, bar: BAR, rows }, null, 2));
console.log(`two-doc-compare-01 ${name}: wrote ${join(OUT_DIR, `${name}.json`)}`);
