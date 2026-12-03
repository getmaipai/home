// PROMPT-QUALITY-BENCH (brief P5): do thin prompts ("lofi beats", "dog barking", "whisper the first line, then laugh") come out well
// in the three Create modes? 20 rows per mode (datasets/prompt-quality.json) scored by the rubric in promptQualityScore.ts.
//
// --fake (the default, offline): a stub chat engine (withStub, tests/turnMachine/toolHarness.ts) answers the tool-call round with the row's
// canned call, offered through the real `toolSpecFor("generate_music")` spec, and answers the song writer with a canned sheet. The rest is
// the real code: `generateMusicArgs`, `detectInstrumental`, `writeSong` (the P2 writer), `fallbackSongTitle`, `expandSoundPrompt`, `planDelivery`.
// It proves the pipeline keeps a good model's output intact; it does not measure a model.
//
// --live: asks the Stack's chat role for the tool call (the tools offered the same way) and then runs the same pipeline, writer included, on
// what the model said. Nothing is started on the music engine. Run it only when the machine is quiet; by hand, from backend/:
//
//   MAIPAI_DATA_DIR=<empty dir under the OS temp root> MAIPAI_BENCH_PASS=route MAIPAI_STACK_URL=http://127.0.0.1:8770 \
//   bun run scripts/bench/prompt-quality-bench.ts --live [--only id,id] [--mode song|sound|speech]
//
// Results of a live run: data-scratch/prompt-quality-bench/results.json (override with MAIPAI_PROMPT_BENCH_OUT).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import dataset from "./datasets/prompt-quality.json";
import { renderReport, scoreRow, type Mode, type Output, type PromptRow, type RowResult } from "./promptQualityScore";

export const ROWS = dataset.rows as PromptRow[];
export const SONG_SECONDS = 45;
const FISH_TAGS = ["sighs", "laughs", "whispers", "gasps", "coughs", "clears throat", "pause", "softly", "hesitates"];
const CHATTERBOX_TAGS = ["laugh", "chuckle", "cough", "sigh", "clear throat", "gasp"];
const LINES: Record<string, string[]> = {
  en: ["The morning finds me walking home", "Every road is calling out my name", "I carry all the little things I know", "Hold on to this one bright day", "Hold on to this one bright day", "We will remember it this way"],
  es: ["La mañana me encuentra en el camino", "Cada paso me lleva a casa", "Guardo lo pequeño que aprendí", "Canta conmigo este día", "Canta conmigo este día", "Lo vamos a recordar así"],
  fr: ["Le matin me trouve sur la route", "Chaque pas me ramène à la maison", "Je garde les petites choses apprises", "Chante avec moi ce jour", "Chante avec moi ce jour", "Nous le garderons ainsi"],
};

type Call = { tool: string; args: Record<string, unknown> };
const cannedCall = (row: PromptRow): Call => row.mode === "speech"
  ? { tool: "make_speech", args: { script: row.canned.script, delivery: row.canned.delivery } }
  : row.mode === "sound" ? { tool: "generate_music", args: { kind: "sound", description: row.canned.description } }
  : { tool: "generate_music", args: { description: row.canned.description, ...(row.canned.language ? { language: row.canned.language } : {}), ...(row.canned.title ? { title: row.canned.title } : {}), ...(row.canned.instrumental !== undefined ? { instrumental: row.canned.instrumental } : {}) } };

/** What Home does with a tool call, with nothing sent to the music or speech engines. Mirrors music/tool.ts (a sung song gets words from the writer). */
export async function pipeline(row: PromptRow, call: Call): Promise<Output | { error: string }> {
  if (row.mode === "speech") {
    const { planDelivery } = await import("@/lib/deliveryTags");
    const args = call.args as { script?: string; delivery?: string };
    if (call.tool !== "make_speech" || typeof args.script !== "string") return { error: `expected make_speech with a script, got ${call.tool}` };
    const voice = row.canned.voice === "fish" ? FISH_TAGS : CHATTERBOX_TAGS;
    const plan = planDelivery(args.script, args.delivery ?? "", voice);
    return { mode: "speech", tags: plan.tags, unmatched: plan.unmatched };
  }
  if (call.tool !== "generate_music") return { error: `expected generate_music, got ${call.tool}` };
  const { generateMusicArgs, detectInstrumental } = await import("@/lib/music/tool");
  const parsed = generateMusicArgs.safeParse(call.args);
  if (!parsed.success) return { error: "the tool arguments did not validate" };
  const value = parsed.data;
  if (row.mode === "sound") {
    if (value.kind !== "sound") return { error: "expected kind sound" };
    const { expandSoundPrompt } = await import("@/lib/music/soundPrompt");
    const sound = await expandSoundPrompt(value.description, { maxChars: 400 });
    return { mode: "sound", prompt: sound.prompt, kind: sound.kind };
  }
  const instrumental = value.instrumental ?? (!value.lyrics && detectInstrumental(value.description));
  let lyrics = value.lyrics?.trim() || "[Instrumental]";
  if (!instrumental && !value.lyrics?.trim()) {
    const { writeSong } = await import("@/lib/music/lyricsWriter");
    const written = await writeSong({ idea: value.description, seconds: SONG_SECONDS, language: value.language, title: value.title });
    if (!written.ok) return { error: written.line };
    lyrics = written.song.lyrics;
  }
  const { fallbackSongTitle } = await import("@/lib/music/songTitle");
  const title = fallbackSongTitle({ description: value.description, lyrics, instrumental, title: value.title });
  return { mode: "song", title, caption: value.description, lyrics, instrumental, language: value.language ?? "unknown", seconds: SONG_SECONDS };
}

const failedRow = (row: PromptRow, error: string): RowResult => ({ id: row.id, mode: row.mode, checks: [{ name: `ran: ${error}`, pass: false }] });

/** The canned song sheet a stub writer returns: the right language and line count for the idea it was given. */
function cannedSheet(rows: PromptRow[], request: { messages: { content?: unknown }[] }): string {
  const user = JSON.parse(String(request.messages.at(-1)?.content ?? "{}")) as { idea?: string; lines?: number };
  const row = rows.find((r) => r.mode === "song" && r.canned.description === user.idea) as Extract<PromptRow, { mode: "song" }> | undefined;
  const base = row?.canned.language?.split("-")[0] ?? "en";
  const pool = LINES[base] ?? LINES.en!;
  const lines = Array.from({ length: user.lines ?? 6 }, (_, i) => pool[i % pool.length]!);
  const half = Math.ceil(lines.length / 2);
  return JSON.stringify({ title: row?.canned.title || "Brand New Day", caption: row?.canned.caption ?? "", lyrics: `[Verse]\n${lines.slice(0, half).join("\n")}\n\n[Chorus]\n${lines.slice(half).join("\n")}`, instrumental: false, language: base, bpm: 90, key: "C major" });
}

export async function runFake(rows: PromptRow[] = ROWS): Promise<RowResult[]> {
  const { withStub } = await import("../../tests/turnMachine/toolHarness");
  const { complete } = await import("@/lib/llm");
  const { toolSpecFor } = await import("@/lib/turnMachine/nodes/model");
  let current: PromptRow | null = null;
  const results: RowResult[] = [];
  await withStub({
    reply: (request) => cannedSheet(rows, request as never),
    calls: () => { if (!current) return undefined; const call = cannedCall(current); return [{ id: `call-${current.id}`, name: call.tool, args: JSON.stringify(call.args) }]; },
  }, async () => {
    for (const row of rows) {
      current = row;
      const spec = toolSpecFor(row.mode === "speech" ? "make_speech" : "generate_music", "adult", row.mode === "speech" ? ({ voiceoverAllowed: true } as never) : undefined);
      if (!spec) { results.push(failedRow(row, "tool not offered")); continue; }
      const asked = await complete("chat", [{ role: "user", content: row.prompt }], { tools: [spec] });
      const first = asked.ok ? asked.value.tool_calls?.[0] : undefined;
      if (!first) { results.push(failedRow(row, "no tool call")); continue; }
      const out = await pipeline(row, { tool: first.tool, args: (first.args ?? {}) as Record<string, unknown> });
      results.push("error" in out ? failedRow(row, out.error) : scoreRow(row, out));
    }
  });
  return results;
}

const argAfter = (flag: string): string | undefined => { const at = process.argv.indexOf(flag); return at < 0 ? undefined : process.argv[at + 1]; };

async function runLive(rows: PromptRow[]): Promise<RowResult[]> {
  const stackUrl = process.env.MAIPAI_STACK_URL;
  if (process.env.MAIPAI_BENCH_PASS !== "route" || !stackUrl) { console.error("prompt-quality-bench --live refused: set MAIPAI_BENCH_PASS=route and MAIPAI_STACK_URL to the running Stack. The bench goes through Home's own Stack client, which reads the key itself; the bench never reads, prints or passes it."); process.exit(2); }
  const { refuseIfGateRunning } = await import("./liveHubQuiet");
  refuseIfGateRunning("prompt-quality-bench");
  const setup = await import("./setup");
  const { setHouseholdSettingValue } = await import("@/lib/settings");
  const { complete } = await import("@/lib/llm");
  const { toolSpecFor } = await import("@/lib/turnMachine/nodes/model");
  await setup.startBench();
  setHouseholdSettingValue("chat.model_id", process.env.MAIPAI_REPLAY_MODEL_ID ?? "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("engines.stack.url", stackUrl);
  const results: RowResult[] = [];
  for (const row of rows) {
    console.log(`[prompt-quality-bench] ${row.id}`);
    const spec = toolSpecFor(row.mode === "speech" ? "make_speech" : "generate_music", "adult", row.mode === "speech" ? ({ voiceoverAllowed: true } as never) : undefined);
    if (!spec) { results.push(failedRow(row, "tool not offered")); continue; }
    const content = row.mode === "speech" ? `Say this out loud${row.canned.delivery ? `, ${row.canned.delivery}` : ""}: ${row.canned.script}` : row.prompt;
    const asked = await complete("chat", [{ role: "user", content }], { tools: [spec] });
    const first = asked.ok ? asked.value.tool_calls?.[0] : undefined;
    if (!first) { results.push(failedRow(row, "no tool call")); continue; }
    const out = await pipeline(row, { tool: first.tool, args: (first.args ?? {}) as Record<string, unknown> });
    results.push("error" in out ? failedRow(row, out.error) : scoreRow(row, out));
  }
  const dir = process.env.MAIPAI_PROMPT_BENCH_OUT ?? join(process.cwd(), "..", "data-scratch", "prompt-quality-bench");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify({ date: new Date().toISOString(), model: "the Stack's chat role", results }, null, 2));
  setup.finishBench({ executed: results.length, engine: "the Stack chat role" });
  return results;
}

if (import.meta.main) {
  const only = argAfter("--only") ? new Set(argAfter("--only")!.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const mode = argAfter("--mode") as Mode | undefined;
  const rows = ROWS.filter((row) => (!only || only.has(row.id)) && (!mode || row.mode === mode));
  if (process.argv.includes("--list")) { for (const m of ["song", "sound", "speech"]) console.log(`${m}: ${rows.filter((r) => r.mode === m).length} rows`); process.exit(0); }
  try {
    const results = process.argv.includes("--live") ? await runLive(rows) : await runFake(rows);
    console.log(renderReport(results));
    if (!process.argv.includes("--live") && results.some((r) => r.checks.some((c) => !c.pass))) process.exitCode = 1;
  } catch (error) { console.error(error); process.exitCode = 1; }
  process.exit(process.exitCode ?? 0);
}
