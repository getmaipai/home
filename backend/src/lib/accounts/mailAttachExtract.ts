// MAIL-ATTACH-01: bounded extraction for mail attachments. The JVM heap
// cap (-Xmx) is the memory limit; the sandbox plus an empty environment is
// the credential and network isolation. No parser ever sees a URL.
import type { Subprocess } from "bun";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { tikaCommand } from "@/lib/documentExtraction";
import { dataDir } from "@/lib/paths";

export const MAIL_ATTACH_MAX_BYTES = 5 * 1024 * 1024;
export const MAIL_ATTACH_TEXT_CAP = 6000;
export const MAIL_ATTACH_TIMEOUT_MS = 15_000;
export const MAIL_ATTACH_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAIL_ATTACH_MEMORY_MB = 512;

export type ExtractFailure = "unsupported" | "too_large" | "timed_out" | "too_much_output" | "unavailable" | "failed";

export type Limits = { timeoutMs: number; maxOutputBytes: number; memoryMb: number };

const TEXT_DECODE_WINDOW_BYTES = 64 * 1024;

/** Wrap argv in the platform sandbox. Throws "no isolation" when none exists.
 * allowRead paths get an explicit file-read* allow after the deny rules (last match wins),
 * so a parser binary inside Home's data directory still opens under the sandbox. */
export function isolatedArgv(argv: string[], allowRead?: readonly string[]): string[] {
  if (process.platform === "darwin") {
    const home = homedir();
    const allows = (allowRead ?? []).map((p) => `(allow file-read* (literal "${p}"))`).join("");
    const profile = `(version 1)(allow default)(deny network*)(deny file-read* (subpath "${dataDir}"))(deny file-read* (subpath "${home}/.config"))(deny file-read* (subpath "${home}/.ssh"))${allows}`;
    return ["/usr/bin/sandbox-exec", "-p", profile, ...argv];
  }
  if (process.platform === "linux" && existsSync("/usr/bin/unshare")) {
    return ["/usr/bin/unshare", "-n", "--", ...argv];
  }
  throw new Error("no isolation");
}

/** Spawn a child with no environment, bounded by time and output size. Never throws. */
export async function runBoundedChild(
  argv: string[],
  input: Uint8Array,
  limits: Limits,
  opts?: { isolate?: boolean; allowRead?: readonly string[] },
): Promise<{ ok: true; text: string } | { ok: false; reason: ExtractFailure }> {
  let wrapped: string[];
  try {
    wrapped = opts?.isolate === false ? argv : isolatedArgv(argv, opts?.allowRead);
  } catch {
    // Fail closed: never run a child unisolated when isolation is expected.
    return { ok: false, reason: "unavailable" };
  }
  let child: Subprocess;
  try {
    child = Bun.spawn(wrapped, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
  } catch {
    return { ok: false, reason: "failed" };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, limits.timeoutMs);
  try {
    try {
      const stdin = child.stdin as unknown as { write(chunk: Uint8Array): void; end(): void };
      stdin.write(input);
      stdin.end();
    } catch {
      // A child that exits before reading stdin is handled by its exit code.
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    let tooMuch = false;
    const stdout = child.stdout as unknown as ReadableStream<Uint8Array>;
    const reader = stdout.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
        if (total > limits.maxOutputBytes) {
          // Stop reading at once; never buffer beyond the limit plus one chunk.
          tooMuch = true;
          child.kill();
          break;
        }
      }
    }
    if (tooMuch) {
      await child.exited;
      return { ok: false, reason: "too_much_output" };
    }
    const exitCode = await child.exited;
    if (timedOut) return { ok: false, reason: "timed_out" };
    if (exitCode !== 0) return { ok: false, reason: "failed" };
    return { ok: true, text: new TextDecoder().decode(concatBytes(chunks)) };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    clearTimeout(timer);
    try {
      child.kill();
    } catch {
      // Already exited.
    }
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

export type ExtractRequest = { kind: "pdf" | "spreadsheet"; bytes: Uint8Array; limits: Limits };
export type ExtractRunner = (req: ExtractRequest) => Promise<string>;

/** Default runner: Tika in a sandboxed child with a heap cap. Throws the failure reason on error. */
async function defaultTikaRunner(req: ExtractRequest): Promise<string> {
  const base = tikaCommand();
  // -Xmx goes to the JVM right after the java binary: the heap cap is the memory limit.
  const argv = [base[0] as string, `-Xmx${req.limits.memoryMb}m`, ...base.slice(1), "--text", "-"];
  // The jar may live inside Home's data directory, which the sandbox denies; allow just it.
  const jar = base[2];
  const out = await runBoundedChild(argv, req.bytes, req.limits, jar === undefined ? {} : { allowRead: [jar] });
  if (out.ok) return out.text;
  throw { reason: out.reason };
}

type MailMediaKind = "pdf" | "spreadsheet" | "text";

function mediaKind(mediaType: string): MailMediaKind | null {
  switch (mediaType) {
    case "application/pdf":
      return "pdf";
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.ms-excel":
      return "spreadsheet";
    case "text/plain":
    case "text/csv":
    case "text/tab-separated-values":
      return "text";
    default:
      return null;
  }
}

/** Trim, drop control characters except newline and tab, then cap at MAIL_ATTACH_TEXT_CAP. */
function cleanCapped(text: string): { text: string; truncated: boolean } {
  const cleaned = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  const truncated = cleaned.length > MAIL_ATTACH_TEXT_CAP;
  return { text: truncated ? cleaned.slice(0, MAIL_ATTACH_TEXT_CAP) : cleaned, truncated };
}

/** Extract capped plain text from a mail attachment; only known types ever run a parser. */
export async function extractAttachmentText(
  input: { bytes: Uint8Array; type: string; name: string },
  deps?: { run?: ExtractRunner },
): Promise<{ ok: true; text: string; truncated: boolean } | { ok: false; reason: ExtractFailure }> {
  if (input.bytes.byteLength > MAIL_ATTACH_MAX_BYTES) return { ok: false, reason: "too_large" };
  const mediaType = (input.type.split(";")[0] ?? "").trim().toLowerCase();
  const kind = mediaKind(mediaType);
  if (kind === null) return { ok: false, reason: "unsupported" };
  if (kind === "text") {
    const window = input.bytes.subarray(0, TEXT_DECODE_WINDOW_BYTES);
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(window);
    return { ok: true, ...cleanCapped(decoded) };
  }
  const limits: Limits = { timeoutMs: MAIL_ATTACH_TIMEOUT_MS, maxOutputBytes: MAIL_ATTACH_MAX_OUTPUT_BYTES, memoryMb: MAIL_ATTACH_MEMORY_MB };
  const run = deps?.run ?? defaultTikaRunner;
  try {
    const raw = await run({ kind, bytes: input.bytes, limits });
    return { ok: true, ...cleanCapped(raw) };
  } catch (err) {
    if (typeof err === "object" && err !== null && typeof (err as { reason?: unknown }).reason === "string") {
      return { ok: false, reason: (err as { reason: ExtractFailure }).reason };
    }
    return { ok: false, reason: "failed" };
  }
}
