// COMPANION-PROMPT-01: runs every fixed holding line through the Stack's real speech engine once and reports how long each comes out.
// A line under about 0.4 s often comes out as a click. Measures length, loudness and edge silence from the WAV; it cannot judge stress or taste.
//   bun scripts/bench/holding-line-tts.ts [--out <dir to keep the wav files>]
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOLDING_LINE_POOLS } from "@/lib/robotHoldingLine";

const base = (process.env.MAIPAI_LLAMA_SERVER_URL ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const token = (process.env.MAIPAI_STACK_HOME_TOKEN ?? readFileSync(process.env.MAIPAI_STACK_HOME_TOKEN_FILE ?? "/usr/local/maipai-home/stack/data/keys/home-view-token", "utf-8")).trim();
const outIdx = process.argv.indexOf("--out");
const outDir = outIdx > 0 ? process.argv[outIdx + 1] : undefined;
if (outDir) mkdirSync(outDir, { recursive: true });

const lines = [...new Set(Object.values(HOLDING_LINE_POOLS).flat())];
console.log(`${lines.length} distinct lines`);
for (const [i, line] of lines.entries()) {
  const form = new FormData();
  form.append("text", line);
  form.append("model", "tts");
  const started = performance.now();
  const res = await fetch(`${base}/v1/audio/speech`, { method: "POST", headers: { "x-maipai-home-token": token }, body: form });
  if (!res.ok) { console.log(`${line} -> HTTP ${res.status}`); continue; }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const ms = Math.round(performance.now() - started);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riff = String.fromCharCode(...bytes.slice(0, 4)) === "RIFF";
  if (!riff) { console.log(`${line} -> not WAV (${res.headers.get("content-type")}), ${bytes.length} bytes`); continue; }
  const rate = view.getUint32(24, true), channels = view.getUint16(22, true), bits = view.getUint16(34, true);
  let dataAt = 12, dataLen = 0;
  while (dataAt + 8 <= bytes.length) { const id = String.fromCharCode(...bytes.slice(dataAt, dataAt + 4)), size = view.getUint32(dataAt + 4, true); if (id === "data") { dataLen = Math.min(size, bytes.length - dataAt - 8); dataAt += 8; break; } dataAt += 8 + size; }
  const samples = bits === 16 ? new Int16Array(bytes.buffer.slice(bytes.byteOffset + dataAt, bytes.byteOffset + dataAt + (dataLen & ~1))) : new Int16Array(0);
  const seconds = samples.length / channels / rate;
  let peak = 0, sum = 0;
  for (const s of samples) { const a = Math.abs(s); if (a > peak) peak = a; sum += s * s; }
  const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
  const quiet = 0.02 * 32768;
  let lead = 0; while (lead < samples.length && Math.abs(samples[lead]!) < quiet) lead++;
  let tail = 0; while (tail < samples.length && Math.abs(samples[samples.length - 1 - tail]!) < quiet) tail++;
  const flag = seconds < 0.4 ? "SHORT" : peak < 0.05 * 32768 ? "QUIET" : "ok";
  console.log(`${String(i + 1).padStart(2)} ${flag.padEnd(5)} ${seconds.toFixed(2)}s  peak ${(peak / 32768).toFixed(2)} rms ${(rms / 32768).toFixed(3)} lead ${(lead / rate).toFixed(2)}s tail ${(tail / rate).toFixed(2)}s  ${ms}ms  "${line}"`);
  if (outDir) writeFileSync(join(outDir, `${String(i + 1).padStart(2, "0")}.wav`), bytes);
}
