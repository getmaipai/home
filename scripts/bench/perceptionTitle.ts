// PERCEPT-01: can the local vision and speech models name a title from a short recorded clip?
// Run:    MAIPAI_STACK_KEY=... bun scripts/bench/perceptionTitle.ts --run <folder>   (the folder holds the clips and truth.json)
// Verify: bun scripts/bench/perceptionTitle.ts --verify
// truth.json is [{ "file": "01.mp4", "title": "..." }]. Clips stay where they are; only titles, answers and file hashes are saved.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RESULT_PATH = join(import.meta.dir, "../../docs/reports/perception-title-bench.json");
const CLIPS_NEEDED = 20;
const PASS_AT = 14;

export interface TitleRow { sha256: string; title: string; answer: string; correct: boolean }
export interface TitleResult { rows: TitleRow[]; verdict: string }

const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

export function namesTitle(answer: string, title: string): boolean {
  const wanted = words(title).replace(/^ (the|a|an) /, " ");
  return wanted.trim().length > 0 && words(answer).includes(wanted);
}

export function verdictFor(correct: number): string {
  return correct >= PASS_AT ? "Name the title from the clip." : "Stop the film and show work instead of naming a title.";
}

export function problems(result: TitleResult | null): string[] {
  if (!result?.rows) return ["no result yet"];
  const found: string[] = [];
  const different = new Set(result.rows.map((row) => row.sha256)).size;
  if (different < CLIPS_NEEDED) found.push(`${different} different clips scored, needs ${CLIPS_NEEDED}`);
  if (result.rows.some((row) => row.correct !== namesTitle(row.answer, row.title))) found.push("a row's score does not match its answer");
  if (result.verdict !== verdictFor(result.rows.filter((row) => row.correct).length)) found.push("the verdict does not match the score");
  return found;
}

async function call(path: string, init: RequestInit): Promise<any> {
  const base = process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770";
  const response = await fetch(new URL(path, base), { ...init, headers: { ...init.headers, authorization: `Bearer ${process.env.MAIPAI_STACK_KEY ?? ""}` }, signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}. Set MAIPAI_STACK_URL and MAIPAI_STACK_KEY to a running, up to date Stack.`);
  return response.json();
}

function form(field: string, bytes: Uint8Array, name: string, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set(field, new Blob([bytes]), name);
  for (const [key, value] of Object.entries(extra)) data.set(key, value);
  return data;
}

async function answerFor(video: Uint8Array): Promise<string> {
  const split = await call("/v1/video/split", { method: "POST", body: form("video", video, "clip.mp4") });
  const spoken = split.audio_wav_b64
    ? (await call("/v1/audio/transcriptions", { method: "POST", body: form("file", Buffer.from(split.audio_wav_b64, "base64"), "clip.wav") })).text
    : "";
  const frames = split.frames.slice(0, 8).map((frame: { jpeg_b64: string }) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${frame.jpeg_b64}` } }));
  const ask = `These are frames from a film or show. Words spoken in it: "${spoken}". Use any text on screen, visible clues and the words. Answer with the title only, or "I cannot tell".`;
  const reply = await call("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "chat", temperature: 0, max_tokens: 60, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: "user", content: [{ type: "text", text: ask }, ...frames] }] }) });
  return String(reply.choices?.[0]?.message?.content ?? "").trim();
}

async function run(folder: string): Promise<void> {
  const truth = JSON.parse(readFileSync(join(folder, "truth.json"), "utf8")) as Array<{ file: string; title: string }>;
  const rows: TitleRow[] = [];
  for (const clip of truth) {
    const video = readFileSync(join(folder, clip.file));
    const answer = await answerFor(video);
    rows.push({ sha256: createHash("sha256").update(video).digest("hex"), title: clip.title, answer, correct: namesTitle(answer, clip.title) });
    console.log(`${rows.length}/${truth.length} ${rows.at(-1)!.correct ? "named" : "missed"}`);
  }
  writeFileSync(RESULT_PATH, `${JSON.stringify({ rows, verdict: verdictFor(rows.filter((row) => row.correct).length) }, null, 2)}\n`);
}

if (import.meta.main) {
  const [mode, folder] = process.argv.slice(2);
  if (mode === "--run" && folder) await run(folder);
  else if (mode !== "--verify") { console.error("Use --run <folder with truth.json> or --verify."); process.exit(2); }
  const result = existsSync(RESULT_PATH) ? (JSON.parse(readFileSync(RESULT_PATH, "utf8")) as TitleResult) : null;
  const found = problems(result);
  console.log(found.length ? `title bench: ${found.join("; ")}` : `title bench: ${result!.rows.filter((row) => row.correct).length} of ${result!.rows.length}. ${result!.verdict}`);
  process.exit(found.length ? 1 : 0);
}
