// COMPANION-PROMPT-01 phase 4: the reply bench. Runs chat-ab-01's spoken arm (the real turn path against the real local chat engine) for each
// tree (old prompt, new prompt) and each companion, over the fixed spoken test lines, then scores every reply with replyStyleScore.
//   bun scripts/bench/companion-prompt-bench.ts --tree <backend dir> --personas buddy,tessa --out <report.md>
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SPOKEN_TEST_LINES } from "./reply-style-lines";
import { scoreReplies, topOpeners } from "@/lib/replyStyleScore";

const arg = (name: string): string => { const i = process.argv.indexOf(`--${name}`); if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`); return process.argv[i + 1]!; };
// One tree, two arms: the old prefix is the default, the new one is switched on by MAIPAI_AB_COMPANION_PROMPT=1 (the same code, so nothing else differs).
const trees = { old: arg("tree"), new: arg("tree") };
const allReplies: Record<string, { said: string; reply: string; ttftMs?: number }[]> = {};
const personas = arg("personas").split(",");
const outFile = arg("out");
const scratch = mkdtempSync(join(tmpdir(), "cp-bench-"));
const itemsFile = join(scratch, "items.json");
writeFileSync(itemsFile, JSON.stringify({ items: SPOKEN_TEST_LINES.map((prompt, i) => ({ id: `cp-${String(i + 1).padStart(2, "0")}`, prompt })) }));

const rows: string[] = [];
const samples: string[] = [];
const openers: string[] = [];
for (const persona of personas) for (const [label, dir] of Object.entries(trees)) {
  const out = join(scratch, `${label}-${persona}`);
  const env = { ...process.env, MAIPAI_BENCH_SEARCH: "down", MAIPAI_AB_IGNORE_GATES: "1", MAIPAI_DATA_DIR: mkdtempSync(join(tmpdir(), "cp-data-")), MAIPAI_LLAMA_SERVER_URL: "http://127.0.0.1:8770", MAIPAI_EMBED_URL: "http://127.0.0.1:8770", MAIPAI_AB_EMBED: "off", MAIPAI_AB_OUT: out, MAIPAI_AB_SPOKEN_PROMPTS: itemsFile, MAIPAI_AB_PERSONA: persona, ...(label === "new" ? { MAIPAI_AB_COMPANION_PROMPT: "1" } : {}) };
  console.log(`[cp-bench] ${label} ${persona}`);
  const run = spawnSync("bun", ["run", "scripts/bench/chat-ab-01.ts", "--group", "spoken", "--runs", process.env.CP_BENCH_RUNS ?? "1"], { cwd: dir, env, encoding: "utf8", timeout: 1_800_000 });
  if (run.status !== 0) { rows.push(`| ${label} | ${persona} | failed: ${(run.stderr || run.stdout).slice(-200).replace(/\s+/g, " ")} |`); continue; }
  const results = JSON.parse(readFileSync(join(out, "results.json"), "utf8")) as { runs: { item: string; prompt: string; reply: string }[] };
  const items = results.runs.filter((r) => r.reply.trim().length > 0).map((r) => ({ said: r.prompt, reply: r.reply }));
  allReplies[`${label}-${persona}`] = results.runs.map((r) => ({ said: r.prompt, reply: r.reply, ttftMs: (r as { ttftMs?: number }).ttftMs }));
  const s = scoreReplies(items);
  rows.push(`| ${label} | ${persona} | ${s.total} | ${s.praiseOpener} | ${s.echo} | ${s.trailingQuestion} | ${s.tooLong} | ${s.assistantPhrase} | ${s.stiffRefusal} | ${s.meanWords.toFixed(1)} |`);
  openers.push(`- ${label} ${persona}: ${topOpeners(items.map((i) => i.reply), 5).map((o) => `"${o.opener}" x${o.count}`).join(", ") || "none repeated"}`);
  samples.push(`### ${label} ${persona}\n\n${results.runs.slice(0, 8).map((r) => `- "${r.prompt}" -> ${r.reply.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}\n`);
}
const report = `# Companion prompt reply bench, ${new Date().toISOString().slice(0, 10)}\n\nSpoken arm of chat-ab-01 against the real local chat engine, the fixed lines per run, scored by replyStyleScore. Counts are replies out of the total.\n\n| prompt | companion | replies | praise opener | echo | trailing question | over 40 words | assistant phrase | stiff refusal | mean words |\n|---|---|---|---|---|---|---|---|---|---|\n${rows.join("\n")}\n\n## Openers a run repeats (top five)\n\n${openers.join("\n")}\n\n## First eight replies of each run\n\n${samples.join("\n")}`;
writeFileSync(outFile, report);
writeFileSync(outFile.replace(/\.md$/, ".replies.json"), JSON.stringify(allReplies, null, 1));
console.log(report);
