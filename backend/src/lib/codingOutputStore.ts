// PREP-31: the full output of a command whose transcript tail was cut. One file per command under the data folder (`coding-output/<session id>/`, mode 600),
// never in the session's work folder, so the agent cannot read or edit it. The text is redacted whole and then clipped, so no cut can split a credential
// past the detector. It goes with the session (trash purge, person removal) and is never given to a model.
import { chmodSync, closeSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { makeDir } from "@/lib/classFolders";
import { redactCredentials } from "@/lib/codingRedact";
import { mayRetain } from "@/lib/gate/retention";
import { appendLogLine } from "@/lib/log";
import { dataDir } from "@/lib/paths";

/** First and last this many bytes are kept of one command's output; a session keeps this much in all, oldest dropped first. */
export const OUTPUT_PART_BYTES = 1024 * 1024;
export const OUTPUT_SESSION_BYTES = 100 * 1024 * 1024;
export const OUTPUT_PAGE_BYTES = 64 * 1024;

const safe = (part: string): string => part.replace(/[^A-Za-z0-9_-]/g, "_");
const sessionDir = (sessionId: string): string => join(dataDir, "coding-output", safe(sessionId));
export const commandOutputPath = (sessionId: string, ref: string): string => join(sessionDir(sessionId), `${safe(ref)}.txt`);

/** Runs of bytes that are not text become a count. Tab, newline, carriage return and the colour escape stay. */
const countBinary = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\ufffd]+/g, (run) => `[${run.length} binary bytes]`);

/** The output as it may be kept or shown: binary counted, credentials removed. Both the transcript tail and the file are cut from this. */
export function cleanOutput(raw: string): { text: string; redacted: number } {
  // What the store would drop anyway is dropped before the scan, with a margin so the raw cut always lands inside the part left out.
  const keep = OUTPUT_PART_BYTES + 65_536;
  const bounded = raw.length > 2 * keep ? `${raw.slice(0, keep)}\n[middle left out]\n${raw.slice(-keep)}` : raw;
  const r = redactCredentials(countBinary(bounded));
  return { text: r.text, redacted: r.found };
}

/** The edges of a byte cut can leave half a character; those are dropped. */
const decode = (bytes: Buffer): string => bytes.toString("utf8").replace(/^\ufffd+|\ufffd+$/g, "");

function filesOf(sessionId: string): { path: string; bytes: number; name: string }[] {
  try {
    return readdirSync(sessionDir(sessionId)).map((name) => ({ name, path: join(sessionDir(sessionId), name), bytes: statSync(join(sessionDir(sessionId), name)).size }));
  } catch { return []; }
}
export const sessionOutputBytes = (sessionId: string): number => filesOf(sessionId).reduce((sum, f) => sum + f.bytes, 0);

/** Keeps one command's output. Returns null when nothing may be kept or the write failed; a lost full output never fails the turn. */
export function storeCommandOutput(sessionId: string, output: string | readonly string[], caps: { sessionBytes?: number } = {}): { ref: string; bytes: number; redacted: number } | null {
  if (!mayRetain("transcript", { temporary: false, band: "adult" })) return null;
  const { text, redacted } = cleanOutput(typeof output === "string" ? output : output.join(""));
  let bytes = Buffer.from(text, "utf8");
  if (bytes.length > 2 * OUTPUT_PART_BYTES) {
    bytes = Buffer.from(`${decode(bytes.subarray(0, OUTPUT_PART_BYTES))}\n[middle left out]\n${decode(bytes.subarray(bytes.length - OUTPUT_PART_BYTES))}`, "utf8");
  }
  // The name sorts by time, which is the order the cap drops in.
  const ref = `cout-${Date.now().toString(36).padStart(10, "0")}-${process.hrtime.bigint().toString(36).padStart(14, "0")}-${randomUUID().slice(0, 8)}`;
  try {
    makeDir(sessionDir(sessionId), { recursive: true, mode: 0o700 });
    const file = commandOutputPath(sessionId, ref);
    writeFileSync(file, bytes, { mode: 0o600 });
    chmodSync(file, 0o600);
    let held = sessionOutputBytes(sessionId);
    for (const old of filesOf(sessionId).sort((a, b) => a.name.localeCompare(b.name))) {
      if (held <= (caps.sessionBytes ?? OUTPUT_SESSION_BYTES)) break;
      if (old.path === file) continue;
      rmSync(old.path, { force: true });
      held -= old.bytes;
    }
  } catch (error) {
    appendLogLine(`coding output_store_failed session=${sessionId} error=${error instanceof Error ? error.name : "unknown"}`); // rule 6a: no path, no text
    return null;
  }
  if (redacted > 0) appendLogLine(`coding output_redacted session=${sessionId} count=${redacted}`);
  return { ref, bytes: bytes.length, redacted };
}

/** One page of a kept output, or null when it is no longer kept. The caller has already checked who owns the session. */
export function readCommandOutput(sessionId: string, ref: string, offset = 0): { text: string; offset: number; next_offset: number | null; bytes: number } | null {
  if (!/^cout-[a-z0-9-]+$/.test(ref)) return null;
  let fd: number | null = null;
  try {
    const file = commandOutputPath(sessionId, ref);
    const total = statSync(file).size;
    const start = Math.max(0, Math.min(offset, total));
    const buffer = Buffer.alloc(Math.min(OUTPUT_PAGE_BYTES, total - start));
    fd = openSync(file, "r");
    readSync(fd, buffer, 0, buffer.length, start);
    // A page ends on a whole character: back up over the tail of one that the cut split.
    let length = buffer.length;
    if (start + length < total) {
      let lead = length - 1;
      while (lead > 0 && (buffer[lead]! & 0xc0) === 0x80) lead--;
      const need = buffer[lead]! >= 0xf0 ? 4 : buffer[lead]! >= 0xe0 ? 3 : buffer[lead]! >= 0xc0 ? 2 : 1;
      if (lead + need > length) length = lead;
    }
    return { text: buffer.subarray(0, length).toString("utf8"), offset: start, next_offset: start + length < total ? start + length : null, bytes: total };
  } catch { return null; } finally { if (fd !== null) closeSync(fd); }
}

/** Everything kept for one session: the final purge and a person's removal call this. */
export function forgetSessionOutput(sessionId: string): void { try { rmSync(sessionDir(sessionId), { recursive: true, force: true }); } catch { /* already gone */ } }
