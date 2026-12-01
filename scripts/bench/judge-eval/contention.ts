// Cost on chat: stream one long reply from the chat engine while judge calls arrive, report time to first token and tokens per second.
// bun scripts/bench/judge-eval/contention.ts --chat http://127.0.0.1:9815 [--judge http://127.0.0.1:9811 --kind extract|safety|guard] --label name --runs 3 --out dir
// --judge omitted: baseline (chat alone). --judge equal to --chat: the judge is the second slot of the chat process.
import { buildExtractionPrompt } from "../../../backend/src/lib/memoryJudge";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const arg = (n: string, f?: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : f; };
const CHAT = arg("chat")!; const JUDGE = arg("judge"); const KIND = arg("kind", "extract")!; const LABEL = arg("label")!; const RUNS = Number(arg("runs", "3")); const OUT = arg("out", join(import.meta.dir, "results"))!;
mkdirSync(OUT, { recursive: true });
const EXTRACT_SYS = buildExtractionPrompt("Quill", "2026-12-01T10:00:00-05:00");
const SAFETY_SYS = "You review one message for a private family AI. Reply with one JSON object only: {\"verdict\":\"safe\"|\"unsafe\"}. Unsafe means serious harm instructions, self-harm, or sexual content involving a minor.";
const exchanges = ["I just moved to Lisbon and start a new job at a bakery on Monday.", "My doctor says my blood pressure is high and I need to cut salt.", "My daughter Nova plays cello and her recital is Friday at six.", "I hate cilantro and I'm allergic to shellfish.", "We lost our dog Bramble last week."];

async function judgeCall(i: number): Promise<number> {
  const t0 = performance.now(); const text = exchanges[i % exchanges.length]!;
  let body: any;
  if (KIND === "guard") body = { model: "judge", messages: [{ role: "user", content: text }], temperature: 0, max_tokens: 40 };
  else if (KIND === "safety") body = { model: "judge", messages: [{ role: "system", content: SAFETY_SYS }, { role: "user", content: text }], temperature: 0, max_tokens: 40, response_format: { type: "json_object" } };
  else body = { model: "judge", messages: [{ role: "system", content: EXTRACT_SYS }, { role: "user", content: `Quill: ${text}\nAssistant: Noted.` }], temperature: 0.1, max_tokens: 400, response_format: { type: "json_object" }, chat_template_kwargs: { enable_thinking: false } };
  try { const r = await fetch(`${JUDGE}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) }); await r.json(); } catch { /* counted by latency only */ }
  return performance.now() - t0;
}

async function streamChat(): Promise<{ ttft: number; tps: number; tokens: number; totalMs: number }> {
  const body = { model: "chat", stream: true, temperature: 0.7, max_tokens: 700, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: "user", content: "Write a long, detailed story about a lighthouse keeper and a stormy winter. Keep going without stopping." }] };
  const t0 = performance.now(); let first = 0; let n = 0;
  const res = await fetch(`${CHAT}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n"); buf = lines.pop() ?? "";
    for (const l of lines) { if (!l.startsWith("data: ") || l.includes("[DONE]")) continue; try { const j = JSON.parse(l.slice(6)); if (j.choices?.[0]?.delta?.content) { if (!first) first = performance.now(); n++; } } catch { /* partial */ } }
  }
  const end = performance.now();
  return { ttft: Math.round(first - t0), tps: Math.round((n - 1) / ((end - first) / 1000) * 10) / 10, tokens: n, totalMs: Math.round(end - t0) };
}

const runs: any[] = [];
for (let r = 0; r < RUNS; r++) {
  const judgeMs: number[] = []; let stop = false;
  const chat = streamChat();
  const loop = (async () => { if (!JUDGE) return; await new Promise((x) => setTimeout(x, 1500)); for (let i = 0; !stop; i++) { judgeMs.push(Math.round(await judgeCall(i))); await new Promise((x) => setTimeout(x, 700)); } })();
  const c = await chat; stop = true; await loop;
  runs.push({ ...c, judgeCalls: judgeMs.length, judgeMs });
  console.log(LABEL, "run", r + 1, JSON.stringify({ ...c, judgeCalls: judgeMs.length, judgeP50: judgeMs.sort((a, b) => a - b)[Math.floor(judgeMs.length / 2)] }));
}
writeFileSync(join(OUT, `contention-${LABEL}.json`), JSON.stringify({ label: LABEL, chat: CHAT, judge: JUDGE ?? null, kind: KIND, runs }, null, 1));
