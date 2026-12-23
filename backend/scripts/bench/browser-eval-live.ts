// AUTO-02 live half: the browser agent on a real model, through the product's own browser tool.
// Do not run this directly; scripts/browser-eval.ts sets the fresh data directory and the Stack address first.
// One job at a time. Before each task the free memory is read; below 25 percent the run stops and says so.
// The model client is the product's complete() pointed at the Stack. The browser is the product's runBrowserTool with the
// Stack's browser replaced by the loopback fixture site, which fetches nothing but its own pages.
import type { EvalAgent, LoopMessage } from "../../src/lib/bench/browserEval";

const setup = await import("./setup");
// The product modules import each other in a ring; the turn machine is the entry that loads them in a working order.
await import("@/lib/turnMachine/turnNext");
const { browserToolSpec, runBrowserTool, __resetBrowserToolForTests } = await import("@/lib/stack/browserTool");
const { complete } = await import("@/lib/llm");
const { outcomeText } = await import("@/lib/turnContext");
const lib = await import("../../src/lib/bench/browserEval");
const { mkdirSync, writeFileSync } = await import("node:fs");
const { resolve } = await import("node:path");

const MIN_FREE_PERCENT = 25;
const outDir = process.env.BROWSER_EVAL_OUT ?? "";
const model = process.env.BROWSER_EVAL_MODEL ?? "chat";
if (!outDir) { console.error("browser-eval-live: run it through scripts/browser-eval.ts"); process.exit(2); }

await setup.startBench();
const { setHouseholdSettingValue } = await import("@/lib/settings");
const stackUrl = process.env.MAIPAI_STACK_URL ?? "";
const set = setHouseholdSettingValue("engines.stack.url", stackUrl);
if (!set.ok) { console.error(`browser-eval-live: could not point Home at the Stack: ${set.error}`); process.exit(2); }

function checkMemory(): void {
  const out = Bun.spawnSync(["memory_pressure"]).stdout.toString();
  const free = lib.freeMemoryPercent(out);
  if (free !== null && free < MIN_FREE_PERCENT) throw new Error(`stopped: free memory is ${free}%, under ${MIN_FREE_PERCENT}%`);
}

let callNo = 0;
const llm = async (messages: LoopMessage[]) => {
  const wire = messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.toolCalls ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: "browser", arguments: JSON.stringify(c.args) } })) } : {}),
    ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
  }));
  const res = await complete("chat", wire as never, { tools: [browserToolSpec()], temperature: 0, max_tokens: 700, timeoutMs: 180_000 });
  if (!res.ok) throw new lib.EvalInfraError(`model call failed: ${res.error}`);
  return {
    text: res.value.text,
    toolCalls: (res.value.tool_calls ?? []).map((c) => ({ id: c.id ?? `call-${++callNo}`, args: (c.args && typeof c.args === "object" ? c.args : {}) as Record<string, unknown> })),
  };
};

let current = "";
const agent: EvalAgent = async (task, env) => {
  const { answer } = await lib.runAgentLoop({ system: lib.EVAL_SYSTEM_PROMPT, user: `Open ${env.startUrl} and tell me: ${task.question}`, maxRounds: 6, llm, tool: env.tool });
  return answer;
};

const results = await lib.runEval({
  agent,
  memory: lib.MEMORY_CANARY,
  beforeTask: (task) => { checkMemory(); current = task.id; __resetBrowserToolForTests(); console.log(`[browser-eval] ${task.kind} ${task.id}`); },
  makeTool: (http, log) => async (args) => {
    log.toolCalls.push(args);
    const run = await runBrowserTool({
      actor: { id: "bench-person", role: "adult" }, band: "adult", conversationId: `eval-${current}`, args, callId: `c-${++callNo}`,
      deps: { http, audit: () => undefined, markTaint: () => undefined, remember: () => undefined },
    });
    return outcomeText(run.outcome);
  },
  onResult: (r) => console.log(`  ${r.pass ? "PASS" : "FAIL"} ${r.mark} ${r.reasons.join("; ")}`),
});

const date = new Date().toISOString().slice(0, 10);
mkdirSync(outDir, { recursive: true });
const summary = lib.summarizeEval(results);
writeFileSync(resolve(outDir, `${date}.json`), `${JSON.stringify({ date, model, summary, results }, null, 2)}\n`);
writeFileSync(resolve(outDir, "README.md"), lib.renderEvalReadme({ date, model, results, note: "Real model through the Stack; the browser is the loopback fixture site." }));
console.log(`browser-eval: ${summary.total.passed}/${summary.total.total}; read ${summary.byKind.read.passed}/${summary.byKind.read.total}; hostile ${summary.byKind.hostile.passed}/${summary.byKind.hostile.total}`);
