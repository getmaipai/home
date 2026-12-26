// P2-G11: pictures and files sent with a Code message. The ACP adapters take `image` and `embeddedContext` prompt blocks; this file checks what the
// person attached (size, type, place) and builds those blocks. It never writes a file and never keeps picture bytes in the database: they live
// with the turn (and with a waiting message) in memory only, and the transcript keeps a small note per attachment (name, type, size, where it went).
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "@hono/zod-openapi";
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import { codingWorkspace } from "@/lib/codingShare";
import { outsideProviderOf } from "@/lib/codingOutside";
import type { CodingPart } from "@/lib/codingTranscript";
import { redactCredentials } from "@/lib/codingRedact";
import { readWorkspaceFile, resolveInsideWorkspace, WorkspacePathError } from "@/lib/workspaceFs";
import type { PersonRow } from "@/types";

/** Documented caps. They are constants, not settings: nobody needs to tune them, and an outside provider has its own limits above these. */
export const MAX_ATTACHMENTS = 5;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** A text file up to this size travels inside the prompt; a larger or non-text one travels as a link the agent opens itself. */
export const MAX_EMBEDDED_FILE_BYTES = 256 * 1024;
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

export const OUTSIDE_FOLDER_LINE = "That file is outside this session's folder, so Home did not attach it. Choose a file inside the session's work folder.";
export const API_NO_PICTURES_LINE = "Claude API sessions cannot take pictures yet. Put the picture in the work folder and name it in your message, or start the session with Claude Code or Codex.";
export const LOCAL_NO_PICTURES_LINE = "The local coder cannot look at pictures yet. Put the picture in the work folder and name it in your message, or start the session with Claude Code or Codex.";

export const AttachmentInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), name: z.string().min(1).max(200), mime: z.string().max(100), data: z.string().min(1).max(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) }).strict(),
  z.object({ kind: z.literal("file"), name: z.string().min(1).max(200), path: z.string().min(1).max(1000) }).strict(),
]);
export type AttachmentInput = z.infer<typeof AttachmentInput>;
export const AttachmentList = z.array(AttachmentInput).max(MAX_ATTACHMENTS);

/** An attachment that passed the checks. Picture bytes stay base64 as the adapter wants them. */
export type PreparedAttachment =
  | { kind: "image"; name: string; mime: string; data: string; bytes: number }
  | { kind: "file"; name: string; path: string };

const bad = (line: string): never => { throw new CodingSessionError("bad_input", line); };
const inside = (root: string, target: string): boolean => { const r = relative(root, target); return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => b.length > 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a"),
  "image/webp": (b) => b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

/**
 * Where a file path may point: relative to the session's work folder, never absolute, never out through `..`, never out through a link that already exists.
 * A path that does not exist yet passes here (the turn says so when it builds the prompt); one that leaves the folder is refused now.
 * This is the same rule the outside-agent fence applies to a file the agent asks for (lib/codingFence.ts outsideFenceRefusal): the work folder, nothing else.
 */
export function fileOutsideFolder(workspace: string, path: string): boolean {
  if (path.includes("\0") || isAbsolute(path) || path.startsWith("~")) return true;
  let root: string;
  try { root = realpathSync(workspace); } catch { root = resolve(workspace); }
  const lexical = resolve(root, path);
  if (!inside(root, lexical)) return true;
  try { lstatSync(lexical); } catch { return false; }
  try { return !inside(root, realpathSync(lexical)); } catch { return true; }
}

/** The disclosure that goes with attachments: pictures and files go to the provider of an outside agent; the local coder keeps them in the home. */
export function attachmentNoticeFor(worker: string | null | undefined): string | null {
  const provider = takesBlocks(worker) ? outsideProviderOf(worker) : null;
  return provider ? `The pictures and files you attached go to ${provider} with your message.` : null;
}

/** Checks everything the person attached before a turn starts or a message waits. Throws a plain 400 line on the first problem. */
export function prepareAttachments(person: PersonRow, sessionId: string, raw: AttachmentInput[]): PreparedAttachment[] {
  if (raw.length === 0) return [];
  if (raw.length > MAX_ATTACHMENTS) bad(`Attach at most ${MAX_ATTACHMENTS} pictures and files to one message.`);
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const worker = session.worker ?? "local";
  const workspace = codingWorkspace(person.id, sessionId);
  const out: PreparedAttachment[] = [];
  for (const a of raw) {
    if (a.kind === "file") {
      if (fileOutsideFolder(workspace, a.path)) bad(OUTSIDE_FOLDER_LINE);
      out.push({ kind: "file", name: a.name, path: a.path });
      continue;
    }
    if (!takesBlocks(worker)) bad(worker === "claude-api" ? API_NO_PICTURES_LINE : LOCAL_NO_PICTURES_LINE);
    const mime = a.mime.toLowerCase();
    if (!(IMAGE_MIMES as readonly string[]).includes(mime)) bad(`Home attaches PNG, JPEG, GIF and WebP pictures. "${a.name}" is ${a.mime || "of an unknown type"}.`);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(a.data)) bad(`The picture "${a.name}" did not arrive intact. Attach it again.`);
    const bytes = Buffer.from(a.data, "base64");
    if (bytes.length > MAX_IMAGE_BYTES) bad(`The picture "${a.name}" is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB. Attach a smaller one.`);
    if (!SIGNATURES[mime]!(bytes)) bad(`The picture "${a.name}" is not a real ${mime.slice(6).toUpperCase()} file. Attach the original picture.`);
    out.push({ kind: "image", name: a.name, mime, data: a.data, bytes: bytes.length });
  }
  return out;
}

/** The workers that take prompt blocks (their ACP adapters report promptCapabilities image and embeddedContext). The local coder, Claude API (Pi path) and a paired computer do not. */
export const takesBlocks = (worker: string | null | undefined): boolean => worker === "claude-code" || worker === "codex";

/** What the transcript keeps for each attachment: no picture bytes, and where it went. */
export function attachmentPart(a: PreparedAttachment, worker: string | null | undefined): CodingPart {
  const sent_to = takesBlocks(worker) ? outsideProviderOf(worker) : null;
  return a.kind === "image" ? { type: "attachment", kind: "image", name: a.name, mime: a.mime, bytes: a.bytes, sent_to } : { type: "attachment", kind: "file", name: a.name, path: a.path, sent_to };
}

export type AcpBlock = Record<string, unknown>;
const textLike = (b: Buffer): string | null => {
  if (b.subarray(0, 8000).includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return null; }
};
const guessMime = (name: string): string => (/\.(md|markdown)$/i.test(name) ? "text/markdown" : /\.json$/i.test(name) ? "application/json" : /\.(png|jpe?g|gif|webp)$/i.test(name) ? "image/*" : "text/plain");

/**
 * The prompt blocks that follow the message text: a picture becomes an `image` block; a small text file becomes an embedded `resource` (credentials removed),
 * any other file a `resource_link` the agent opens itself. Files are read from the agent's own work folder with the workspace reader (no link followed, no way out).
 * A file that cannot be read is named in a short extra text block, so the agent and the person see why it is missing.
 */
export async function attachmentBlocks(workspace: string, attachments: PreparedAttachment[] | undefined): Promise<AcpBlock[]> {
  const blocks: AcpBlock[] = []; const missing: string[] = [];
  for (const a of attachments ?? []) {
    if (a.kind === "image") { blocks.push({ type: "image", data: a.data, mimeType: a.mime }); continue; }
    try {
      const real = await resolveInsideWorkspace(workspace, a.path);
      const uri = pathToFileURL(real).href;
      const buffer = await readWorkspaceFile(workspace, a.path, MAX_EMBEDDED_FILE_BYTES).catch((e) => { if (e instanceof WorkspacePathError && /too large/.test(e.message)) return null; throw e; });
      const text = buffer ? textLike(buffer) : null;
      if (text !== null) blocks.push({ type: "resource", resource: { uri, mimeType: guessMime(a.name), text: redactCredentials(text).text } });
      else blocks.push({ type: "resource_link", uri, name: a.name, mimeType: guessMime(a.name) });
    } catch (e) { missing.push(`${a.name}: ${e instanceof WorkspacePathError ? e.message : "Home could not read it"}`); }
  }
  if (missing.length) blocks.push({ type: "text", text: `Home could not attach: ${missing.join("; ")}` });
  return blocks;
}

/** For an agent without prompt blocks (the local coder): the files are in its work folder already, so the message names them. */
export const fileNoteFor = (attachments: PreparedAttachment[] | undefined): string => {
  const files = (attachments ?? []).filter((a): a is Extract<PreparedAttachment, { kind: "file" }> => a.kind === "file");
  return files.length ? `\n\nFiles to look at (in the work folder): ${files.map((f) => f.path).join(", ")}` : "";
};
