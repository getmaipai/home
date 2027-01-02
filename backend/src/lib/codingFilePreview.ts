// Code file panel: pictures, PDF and HTML from a session's folder (docs/design/code-file-preview-2027-01-02.md). The agent wrote every one of these
// files, so the type list is closed and must agree with the first bytes, the size is capped, and HTML leaves here without script, frames or link addresses.
import { openSessionBytes } from "@/lib/codingWorkspaceView";
import { redactCredentials } from "@/lib/codingRedact";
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

const STILL_POLICY = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>:root{color-scheme:light;background:Canvas;color:CanvasText}</style>`;
const DROPPED = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "base", "link", "portal", "noscript"]);
const ADDRESSES = new Set(["href", "xlink:href", "action", "formaction", "ping", "srcdoc"]);

/** A page that can only be looked at. It also goes into an empty-sandbox frame under its own policy; removing these is the second wall, and the one against links. */
export function stillHtml(page: string): string {
  const cleaned = new HTMLRewriter().on("*", {
    element(el) {
      const tag = el.tagName.toLowerCase();
      if (DROPPED.has(tag) || (tag === "meta" && el.getAttribute("http-equiv") !== null)) { el.remove(); return; }
      for (const [name] of [...el.attributes]) {
        const attribute = name!.toLowerCase();
        if (ADDRESSES.has(attribute) || attribute.startsWith("on")) el.removeAttribute(name!);
      }
    },
  }).transform(page);
  return STILL_POLICY + cleaned;
}

export async function sessionPreview(person: PersonRow, sessionId: string, relative: string): Promise<{ type: string; body: Uint8Array | string }> {
  const ending = /\.([a-z0-9]+)$/i.exec(relative)?.[1]?.toLowerCase() ?? "";
  // Off for now: the cleaner below can be fooled into keeping a link, so a page opens as source only (the text view) until it is rebuilt.
  if (ending === "html" || ending === "htm") throw new CodingSessionError("bad_input", "Home shows an HTML file as source only. Pick it in the file list to read it, or open it on the computer to see the page.");
  const html = false as boolean;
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
    if (text !== null) return { type: "text/plain; charset=utf-8", body: stillHtml(redactCredentials(text).text) };
  }
  throw new CodingSessionError("bad_input", "Home shows pictures (PNG, JPEG, GIF, WebP), PDF and HTML here. Open that file on the computer instead.");
}
