// INTEG-P7 bench runner (rule 13): offers the real household tool specs (house with a synthetic visible-device list, the seven
// household tools an adult owner's written chat turn gets) beside the other tools such a turn carries, and records which tool and
// action the model picks for each row of datasets/integrations-tools.json. One call per row by default (MAIPAI_BENCH_REPEATS).
// The set offered is a fixed approximation of a turn's gated offer (it does not run withTurnToolGates). Writes
// MAIPAI_INTEG_OUT (default data-scratch/integrations-bench-run.json). Same engine settings as the other benches:
//   MAIPAI_DATA_DIR=<fresh dir under the temp root> MAIPAI_LLAMA_SERVER_URL=http://127.0.0.1:8770 MAIPAI_EMBED_URL=http://127.0.0.1:8770 \
//   bun run scripts/bench/integrations-tools-bench.ts
import "./setup"; // CHAT-22: must come before anything that reaches "@/db"
import { finishBench, startBench } from "./setup";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete, type ToolSpec } from "@/lib/llm";
import { withTimeout } from "@maipai/core/src/withTimeout";
import { getEngineStatus, __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { loadManifestOnly } from "@/lib/plugins";
import { sanitizeEngineUrl } from "@/lib/engineIdentity";
import { houseToolSpec } from "@/lib/house/tool";
import { calendarToolSpec } from "@/lib/accounts/calendarTool";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import { HOUSEHOLD_TOOLS } from "@/lib/household";
import dataset from "./datasets/integrations-tools.json";

type Row = { id: string; utterance: string; tool: string; action: string; actionAlt?: string[]; split: "dev" | "heldout" };
const rows = dataset.rows as Row[];
const REPEATS = Math.max(1, Number(process.env.MAIPAI_BENCH_REPEATS ?? 1));
const OTHER_TOOLS = ["websearch", "remind", "timer", "weather", "math", "convert", "recall", "remember", "translate", "news", "generate_image"];

const AREAS: HouseArea[] = ["Garage", "Kitchen", "Living Room", "Back Door", "Front Door", "Bedroom"].map((name) => ({ id: name.toLowerCase().replace(/ /g, "_"), name }));
const ent = (id: string, name: string, kind: HouseEntity["kind"], area: string, sensitive: HouseEntity["sensitive"], deviceClass: string | null): HouseEntity =>
  ({ id, name, kind, area: area.toLowerCase().replace(/ /g, "_"), state: "off", sensitive, deviceClass, rgb: null, brightness: null, sceneMembers: null });
const ENTITIES: HouseEntity[] = [
  ent("cover.garage_door", "Garage Door", "cover", "Garage", "garage", "garage"),
  ent("lock.back_door", "Back Door", "lock", "Back Door", "lock", null),
  ent("lock.front_door", "Front Door", "lock", "Front Door", "lock", null),
  ent("light.kitchen_ceiling", "Ceiling", "light", "Kitchen", null, null),
  ent("light.living_lamp", "Lamp", "light", "Living Room", null, null),
  ent("switch.bedroom_fan", "Fan", "fan", "Bedroom", null, null),
];

function offered(): ToolSpec[] {
  const actor = { id: "bench-owner", role: "owner" } as const;
  const specs: ToolSpec[] = [houseToolSpec({ visible: ENTITIES, areas: AREAS, actor: { id: actor.id, role: "owner", band: "adult" } as never })];
  for (const tool of HOUSEHOLD_TOOLS) {
    // The gate needs a linked service (camera, Plex, NAS); the bench bypasses it, as for a household that linked them all.
    specs.push(tool.spec({ actor, band: "adult" }));
  }
  // The chat's own calendar tool (virtual, not the calendar package).
  specs.push(calendarToolSpec({ canWrite: true, calendars: [] }));
  const missing: string[] = [];
  for (const id of OTHER_TOOLS) {
    const loaded = loadManifestOnly(id);
    if (loaded.ok) specs.push({ id, description: loaded.value.description, args: loaded.value.args }); else missing.push(id);
  }
  if (missing.length) console.log(`Other tools not loaded: ${missing.join(", ")}`);
  return specs;
}

async function timed(...args: Parameters<typeof complete>): ReturnType<typeof complete> {
  try { return await withTimeout(complete(...args), 120_000, () => new Error("bench request timed out")); }
  catch { return { ok: false, status: 503, code: "unavailable", error: "bench request timed out after 120s" }; }
}

type Pick = { tool: string; action: string | null; args: unknown };
type Record_ = { id: string; split: string; utterance: string; want: { tool: string; action: string[] }; picks: Pick[]; reply_error: string | null; tool_ok: boolean; action_ok: boolean };

async function main(): Promise<{ executed: number; engine: string }> {
  await startBench();
  await complete("chat", [{ role: "user", content: "hello" }]);
  const status = getEngineStatus();
  const engine = `chat ${status.kind} at ${sanitizeEngineUrl(process.env.MAIPAI_LLAMA_SERVER_URL)}, model ${status.modelId ?? "n/a"}`;
  const tools = offered();
  console.log(`Engine: ${engine}\nOffered ${tools.length} tools: ${tools.map((t) => t.id).join(", ")}\n`);
  const out: Record_[] = [];
  let executed = 0;
  for (const row of rows) for (let i = 0; i < REPEATS; i++) {
    const result = await timed("chat", [{ role: "user", content: row.utterance }], { tools, tool_choice: "auto" });
    const want = { tool: row.tool, action: [row.action, ...(row.actionAlt ?? [])] };
    if (!result.ok) { out.push({ id: row.id, split: row.split, utterance: row.utterance, want, picks: [], reply_error: result.error, tool_ok: false, action_ok: false }); continue; }
    executed++;
    const picks = (result.value.tool_calls ?? []).map((call) => { const args = (call.args ?? {}) as { action?: unknown }; return { tool: call.tool, action: typeof args.action === "string" ? args.action : null, args: call.args ?? null }; });
    const first = picks.find((p) => p.tool === row.tool);
    const tool_ok = first !== undefined;
    const action_ok = picks.some((p) => p.tool === row.tool && p.action !== null && want.action.includes(p.action));
    out.push({ id: row.id, split: row.split, utterance: row.utterance, want, picks, reply_error: null, tool_ok, action_ok });
    console.log(`${action_ok ? "OK " : tool_ok ? "TOOL" : "MISS"} ${row.id} "${row.utterance}" -> ${picks.length ? picks.map((p) => `${p.tool}/${p.action ?? "-"}`).join(", ") : "[]"} (want ${row.tool}/${want.action.join("|")})`);
  }
  writeFileSync(process.env.MAIPAI_INTEG_OUT ?? join(process.cwd(), "..", "data-scratch", "integrations-bench-run.json"), JSON.stringify({ engine, date: new Date().toISOString(), offered: tools.map((t) => t.id), repeats: REPEATS, results: out }, null, 1));
  return { executed, engine };
}

let summary = { executed: 0, engine: "not run" };
try { summary = await main(); } finally { __resetLlmSupervisorForTests(); }
finishBench(summary);
