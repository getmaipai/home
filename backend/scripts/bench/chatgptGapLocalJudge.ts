// Local diagnostic judge for prompts that must not leave this Mac (sensitive advice) and any core prompt a cloud pass missed.
// Uses the Stack chat role, one request at a time. Appends to judge/results-<config>.jsonl with judge "local-standard".
//   bun run scripts/bench/chatgptGapLocalJudge.ts <config>
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudSafe, loadWordlist } from "./chatgptGapPrivacy";
const DIR = process.env.MAIPAI_GAP_DIR ?? join(process.cwd(), "..", "data-scratch", "chatgpt-gap");
const CONFIG = process.argv[2] ?? "instant";
const TOKEN = readFileSync(process.env.STACK_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8").trim();
const BASE = process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770";
const lines = (p: string) => readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const heldoutPath = join(DIR, "heldout", "turns.jsonl");
const corpus = new Map([...lines(join(DIR, "corpus", "turns.jsonl")), ...(existsSync(heldoutPath) ? lines(heldoutPath) : [])].map((r) => [r.id, r]));
const WORDS = loadWordlist();
const runs = lines(join(DIR, "run", `${CONFIG}.jsonl`)).filter((r) => (!r.side || r.stratum === "side_web") && r.answer && !r.error);
const outPath = join(DIR, "judge", `local-${CONFIG}.jsonl`);
const have = new Set((() => { try { return lines(outPath); } catch { return []; } })().map((r) => String(r.key).replace(/\|diag$/, "")));
// Only rows the privacy gate holds back from the cloud are judged here; the rest get the cloud judge.
const todo = runs.filter((r) => { const t = corpus.get(r.id); return !have.has(r.id) && !cloudSafe({ target: t.target, context: t.context, reference: t.answer, local: r.answer }, WORDS); });
console.log(`${todo.length} to judge locally`);
const RULES = `You diagnose how a candidate chat answer (B) differs from a reference answer (A) to the same user message. Not a contest. Reply with ONE JSON object only, these keys and labels:
length: much_shorter|shorter|similar|longer|much_longer; formality: more_formal|same|more_casual; warmth: colder|same|warmer; invented: none|minor|major (specific claims in B that look made up); off_base: none|partial|full; missing: none|some|major (what A covers that B skips); directness: answers_first|buries_answer|asks_instead; hedging: less|same|more; filler: none|some|a_lot; formatting: lighter|same|heavier; fix: one short imperative sentence that would make B read like A.`;
for (const run of todo) {
  const r = corpus.get(run.id);
  const web = r.stratum === "side_web" ? "\n(The reference answer A used live web search; B had no search tool.)" : "";
  const user = `User message: ${r.target.slice(0, 3000)}${web}\n\nANSWER A (reference):\n${r.answer.slice(0, 6000)}\n\nANSWER B (candidate):\n${run.answer.slice(0, 6000)}`;
  let obj: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 40 && !obj; attempt++) {
    const res = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", "x-maipai-home-token": TOKEN }, body: JSON.stringify({ model: "chat", messages: [{ role: "system", content: RULES }, { role: "user", content: user }], stream: false, temperature: 0.2, max_tokens: 400, chat_template_kwargs: { enable_thinking: false }, response_format: { type: "json_object" } }), signal: AbortSignal.timeout(300_000) }).catch(() => null);
    const j = res ? ((await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[]; error?: unknown } | null) : null;
    const text = j?.choices?.[0]?.message?.content ?? "";
    if (!text) { await new Promise((x) => setTimeout(x, 30_000)); continue; }
    try { obj = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { obj = null; if (attempt > 3) break; }
  }
  if (!obj) { console.log("no label", run.id.slice(0, 8)); continue; }
  appendFileSync(outPath, JSON.stringify({ key: `${run.id}|diag`, ...obj, judge: "local-standard" }) + "\n");
  console.log("ok", run.id.slice(0, 8));
}
