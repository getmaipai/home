// Held-out draw: a second sample from the same export with another seed, none of sample-v1's conversations, and a quick-question
// stratum sized to its share of the fair pool (sample-v1 drew only 10 of 2,281 quick questions). Writes
// <out>/heldout/corpus/turns.jsonl and sample-heldout.json. Reads the export in place; no text leaves the Mac.
//   bun run scripts/bench/chatgptGapHeldout.ts --export <dir> --out <data-scratch/chatgpt-gap>
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extract, readExportDir, STRATA } from "./chatgptGapExtract";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1] ?? null; };
const exportDir = arg("--export"); const out = arg("--out");
if (!exportDir || !out) { console.error("Usage: --export <dir> --out <dir>"); process.exit(2); }
const v1 = JSON.parse(readFileSync(join(out, "sample-v1.json"), "utf-8")) as { candidates: { id: string; conversationId: string }[] };
const used = new Set(v1.candidates.map((c) => c.conversationId));
const counts: Record<string, number> = { quick_question: 50, general: 12, how_to_explain: 20, code_tech: 20, math_reasoning: 6, creative: 6, writing_edit: 6, long_context: 6, sensitive_advice: 0, side_web: 0, side_vision: 0 };
for (const s of STRATA) s.count = counts[s.name] ?? 0;
const present = new Set(readdirSync(exportDir));
const result = extract(() => readExportDir(exportDir), { seed: 20261204, hasImageFile: (p) => present.has(p) });
const turns = result.turns.filter((t) => !used.has(t.conversationId));
mkdirSync(join(out, "heldout"), { recursive: true });
writeFileSync(join(out, "heldout", "turns.jsonl"), turns.map((t) => JSON.stringify(t)).join("\n") + "\n");
const per: Record<string, number> = {};
for (const t of turns) per[t.stratum] = (per[t.stratum] ?? 0) + 1;
writeFileSync(join(out, "heldout", "stats.json"), JSON.stringify({ seed: 20261204, kept: turns.length, perStratum: per, droppedForOverlap: result.turns.length - turns.length }, null, 1));
console.log(JSON.stringify({ kept: turns.length, perStratum: per }));
