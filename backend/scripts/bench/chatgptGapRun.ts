// Chat gap run: replays each frozen-sample turn (history with the reference answers as teacher
// forcing, then the target turn) against the Stack's chat role and writes one JSONL row per turn.
// Resumable (skips finished ids), one request at a time. Private data stays under data-scratch.
//   bun run scripts/bench/chatgptGapRun.ts --config instant|thinking [--only core|side|web|all] [--limit N]
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ARG = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1] ?? d); };
const CONFIG = ARG("config", "instant");
const ONLY = ARG("only", "all");
const LIMIT = Number(ARG("limit", "0"));
// The Stack key is read from a file by path (STACK_TOKEN_FILE), never printed or logged.
const TOKEN = readFileSync(process.env.STACK_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8").trim();
const BASE = process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770";
const DIR = process.env.MAIPAI_GAP_DIR ?? join(process.cwd(), "..", "data-scratch", "chatgpt-gap");
const OUT = join(DIR, "run", `${CONFIG}.jsonl`);
mkdirSync(join(DIR, "run"), { recursive: true });

// Pin sampling as the Stack chat record sends it; thinking turn = budget 2,048, reply room 1,536.
const SAMPLING = { temperature: 0.7, top_p: 0.8, top_k: 20, presence_penalty: 1.5 };
const thinking = CONFIG === "thinking";
const extra = thinking
  ? { max_tokens: 3584, thinking_budget_tokens: 2048, chat_template_kwargs: { enable_thinking: true } }
  : { max_tokens: 2048, chat_template_kwargs: { enable_thinking: false } };

interface Row { id: string; side: boolean; stratum: string; context: { role: string; text: string }[]; target: string; imageFiles?: unknown[] }
const rows: Row[] = readFileSync(join(DIR, "corpus", "turns.jsonl"), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const done = new Set(existsSync(OUT) ? readFileSync(OUT, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l).id) : []);
let todo = rows.filter((r) => !done.has(r.id)).filter((r) => (ONLY === "core" ? !r.side : ONLY === "side" ? r.side : ONLY === "web" ? r.stratum === "side_web" : true));
if (LIMIT) todo = todo.slice(0, LIMIT);
console.log(`config ${CONFIG}: ${todo.length} to run, ${done.size} done`);

for (const r of todo) {
  const messages = [...r.context.map((m) => ({ role: m.role, content: m.text })), { role: "user", content: r.target }];
  const t0 = performance.now();
  let out: Record<string, unknown> = {};
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", "x-maipai-home-token": TOKEN }, body: JSON.stringify({ model: "chat", messages, stream: false, ...SAMPLING, ...extra }), signal: AbortSignal.timeout(600_000) });
      const j = (await res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string }; finish_reason?: string }[]; usage?: Record<string, unknown>; timings?: Record<string, unknown>; model?: string; error?: unknown };
      const c = j.choices?.[0];
      out = { answer: c?.message?.content ?? "", reasoningChars: (c?.message?.reasoning_content ?? "").length, finish: c?.finish_reason ?? null, usage: j.usage ?? null, timings: j.timings ?? null, servedModel: j.model ?? null, error: res.ok ? null : JSON.stringify(j.error ?? j).slice(0, 300) };
    } catch (e) { out = { answer: "", error: String(e).slice(0, 300) }; }
    // The engine can be away (another job holds the memory, a swap is under way): wait and retry, do not record it as an answer.
    if (typeof out.error === "string" && /No engine is ready|busy|429|503/.test(out.error)) { await new Promise((r) => setTimeout(r, 30_000)); continue; }
    break;
  }
  const ms = Math.round(performance.now() - t0);
  appendFileSync(OUT, JSON.stringify({ id: r.id, side: r.side, stratum: r.stratum, config: CONFIG, ms, historyMsgs: r.context.length, ...out }) + "\n");
  console.log(r.id.slice(0, 8), ms, String(out.finish), String(out.answer ?? "").length, out.error ?? "");
}
