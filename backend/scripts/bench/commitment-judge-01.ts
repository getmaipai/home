// OPENLOOP-01: does the household model tell a real personal commitment from a past event, a wish, someone else's plan, a question or a request?
// Bar: JUDGE-QUALITY-01's 80 percent on both precision and recall of the yes/no call, and the due phrase found on at least 80 percent of the true positives.
//   MAIPAI_LLAMA_SERVER_URL=<engine> MAIPAI_REPLAY_MODEL_ID=<model id> bun run scripts/bench/commitment-judge-01.ts [--reps N]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refuseIfGateRunning } from "./liveHubQuiet";
import { COMMITMENT_CASES } from "./commitmentCases";

const OUT_DIR = process.env.MAIPAI_KS_OUT ?? join(process.cwd(), "..", "data-scratch", "commitment-judge-01");
const repsAt = process.argv.indexOf("--reps");
const REPS = Math.max(1, Number(repsAt < 0 ? 3 : process.argv[repsAt + 1]));
refuseIfGateRunning("commitment-judge-01");
const chatUrl = process.env.MAIPAI_LLAMA_SERVER_URL?.replace(/\/$/, "");
const modelId = process.env.MAIPAI_REPLAY_MODEL_ID;
if (!chatUrl || !modelId) { console.error("commitment-judge-01 refused: set MAIPAI_LLAMA_SERVER_URL and MAIPAI_REPLAY_MODEL_ID."); process.exit(2); }
const token = (() => { try { return (process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8")).trim(); } catch { return ""; } })();

const PROMPT = (text: string) => `Read what a person said. Decide whether they committed to doing something themselves in the future: a promise, a plan they own, or a task they said they must do. A past event, a wish, a maybe, a question, a request to you, or something another person will do is NOT a commitment.
Answer with only JSON: {"commitment": true or false, "what": "short phrase or empty", "due": "the day or time they named, or empty"}.
What they said: "${text}"`;

async function judge(text: string): Promise<{ commitment: boolean; due: string }> {
  const res = await fetch(`${chatUrl}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-maipai-home-token": token } : {}) }, body: JSON.stringify({ model: modelId, temperature: 0, messages: [{ role: "user", content: PROMPT(text) }] }) });
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const raw = body.choices?.[0]?.message?.content ?? "";
  const match = /\{[\s\S]*\}/.exec(raw);
  try { const parsed = JSON.parse(match ? match[0] : "{}") as { commitment?: unknown; due?: unknown }; return { commitment: parsed.commitment === true, due: typeof parsed.due === "string" ? parsed.due : "" }; } catch { return { commitment: false, due: "" }; }
}

const rows: unknown[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  let tp = 0, fp = 0, fn = 0, dueOk = 0;
  const wrong: string[] = [];
  for (const c of COMMITMENT_CASES) {
    const got = await judge(c.text);
    if (got.commitment && c.commitment) { tp += 1; if (c.due?.test(got.due)) dueOk += 1; else wrong.push(`${c.id}: due "${got.due}"`); }
    else if (got.commitment && !c.commitment) { fp += 1; wrong.push(`${c.id}: false positive`); }
    else if (!got.commitment && c.commitment) { fn += 1; wrong.push(`${c.id}: missed`); }
  }
  const precision = tp / Math.max(1, tp + fp), recall = tp / Math.max(1, tp + fn), dueRate = dueOk / Math.max(1, tp);
  const met = precision >= 0.8 && recall >= 0.8 && dueRate >= 0.8;
  rows.push({ rep, tp, fp, fn, precision, recall, dueRate, met, wrong });
  console.log(`rep ${rep}: precision ${(precision * 100).toFixed(0)}%, recall ${(recall * 100).toFixed(0)}%, due ${(dueRate * 100).toFixed(0)}%, bar ${met ? "met" : "missed"} (${wrong.join("; ")})`);
}
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "results.json"), JSON.stringify({ model: modelId, cases: COMMITMENT_CASES.length, rows }, null, 2));
