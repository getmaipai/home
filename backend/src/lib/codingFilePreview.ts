// Code file panel: pictures, PDF and HTML from a session's folder (docs/design/code-file-preview-2027-01-02.md). The agent wrote every one of these
// files, so the type list is closed and must agree with the first bytes, the size is capped, and HTML leaves here rebuilt from a list of harmless parts.
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { openSessionBytes } from "@/lib/codingWorkspaceView";
import { CodingSessionError } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

export const PREVIEW_BYTES_CAP = 10 * 1024 * 1024;
export const PREVIEW_HTML_CAP = 1024 * 1024;

const starts = (bytes: Buffer, text: string, at = 0) => bytes.subarray(at, at + text.length).toString("latin1") === text;
const PICTURES_AND_PDF: Record<string, { type: string; is: (b: Buffer) => boolean }> = {
  png: { type: "image/png", is: (b) => starts(b, "\x89PNG\r\n\x1a\n") },
  jpg: { type: "image/jpeg", is: (b) => starts(b, "\xff\xd8\xff") },
  jpeg: { type: "image/jpeg", is: (b) => starts(b, "\xff\xd8\xff") },
  gif: { type: "image/gif", is: (b) => starts(b, "GIF87a") || starts(b, "GIF89a") },
  webp: { type: "image/webp", is: (b) => starts(b, "RIFF") && starts(b, "WEBP", 8) },
  pdf: { type: "application/pdf", is: (b) => starts(b, "%PDF-") },
};

/** How long one page may take to clean before Home gives up on it. */
const STILL_MS = 3_000;
const NOT_STILL = "Home cannot show that page safely. Pick Source to read it, or open it on the computer.";

/** The page rebuilt from what Home lists (lib/codingStillPage.ts), in a worker that is ended when its time is up. */
export async function stillPage(page: string, limit = STILL_MS): Promise<string> {
  const worker = new Worker(join(import.meta.dir, "codingStillPageWorker.ts"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const still = await new Promise<string | null>((resolve) => {
      timer = setTimeout(() => resolve(null), limit);
      worker.once("message", (answer: { page: string | null }) => resolve(answer.page));
      worker.once("error", () => resolve(null));
      worker.postMessage(page);
    });
    if (still === null) throw new CodingSessionError("bad_input", NOT_STILL);
    return still;
  } finally { clearTimeout(timer); void worker.terminate(); }
}

export async function sessionPreview(person: PersonRow, sessionId: string, relative: string): Promise<{ type: string; body: Uint8Array | string }> {
  const ending = /\.([a-z0-9]+)$/i.exec(relative)?.[1]?.toLowerCase() ?? "";
  const html = ending === "html" || ending === "htm";
  const listed = PICTURES_AND_PDF[ending];
  const bytes = await openSessionBytes(person, sessionId, relative, html ? PREVIEW_HTML_CAP : PREVIEW_BYTES_CAP);
  if (listed) {
    if (!listed.is(bytes)) throw new CodingSessionError("bad_input", "That file is not what its name says, so Home does not show it. Check the file and try again.");
    return { type: listed.type, body: bytes };
  }
  if (html && !bytes.subarray(0, 8000).includes(0)) {
    let text: string | null = null;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = null; }
    // Text, not a page: the panel puts it in its own still frame, and opening the address shows source only.
    if (text !== null) return { type: "text/plain; charset=utf-8", body: await stillPage(text) };
  }
  throw new CodingSessionError("bad_input", "Home shows pictures (PNG, JPEG, GIF, WebP), PDF and HTML here. Open that file on the computer instead.");
}
