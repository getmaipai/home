/** FILES-READ-01 part C: the Microsoft Graph Files adapter behind the
 * FileSession seam, modeled on graphMail.ts and googleDrive.ts. Plain fetch
 * to one fixed host (GRAPH_BASE), GET only, no SDK. The token source is
 * consulted before every request and never cached here. Errors crossing the
 * seam are a FileError whose message is only the kind string: never a token,
 * never response text, no logs. */

import { MAIL_ATTACH_MAX_BYTES } from "./mailAttachExtract";
import type { TokenSource } from "./mailSession";
import { GRAPH_BASE } from "./graphMail";
import { FileError, type FileRow, type FileSearch, type FileSession } from "./fileSession";

/** Scopes Home asks Graph for at link time: refresh always, drive read only. */
export function graphFilesScopes(): string[] {
  return ["offline_access", "Files.Read"];
}

const SEARCH_TOP = 10;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = MAIL_ATTACH_MAX_BYTES + 1;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface GraphDriveItem {
  id?: unknown;
  name?: unknown;
  size?: unknown;
  file?: { mimeType?: unknown };
  folder?: unknown;
  lastModifiedDateTime?: unknown;
  parentReference?: { path?: unknown };
}

/** "/drive/root:/Money/2026" or "/drives/<id>/root:/Money" -> "/Money/2026";
 * an empty remainder means the drive root. A missing path resolves to null. */
function parentPathOf(parentReference: GraphDriveItem["parentReference"]): string | null {
  const raw = str(parentReference?.path);
  if (raw === "") return null;
  const marker = "root:";
  const at = raw.indexOf(marker);
  if (at < 0) return null;
  return raw.slice(at + marker.length);
}

export async function openGraphFilesSession(deps: {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
  /** A named drive (SharePoint document library); defaults to the user's OneDrive. */
  driveId?: string;
}): Promise<FileSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const drivePart =
    deps.driveId !== undefined && deps.driveId !== ""
      ? `/drives/${encodeURIComponent(deps.driveId)}`
      : "/me/drive";
  const base = `${GRAPH_BASE}${drivePart}`;
  let closed = false;

  /** Ask the token source and make one GET. A token failure is not_connected,
   * an aborted or timed out fetch is timed_out, anything else is failed. */
  async function get(path: string): Promise<Response> {
    let bearer: string;
    try {
      bearer = await deps.tokenSource();
    } catch {
      throw new FileError("not_connected");
    }
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      return await doFetch(`${base}${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${bearer}` },
        signal,
      });
    } catch (err) {
      const errName = (err as { name?: unknown })?.name;
      const aborted = signal.aborted || errName === "AbortError" || errName === "TimeoutError";
      throw new FileError(aborted ? "timed_out" : "failed");
    }
  }

  /** Status mapping: auth refusals mean the link is gone, everything else
   * non-2xx is a plain failure. Response text never reaches the caller. */
  function requireOk(response: Response): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401 || response.status === 403) throw new FileError("not_connected");
    throw new FileError("failed");
  }

  async function getJson(path: string): Promise<unknown> {
    const response = await get(path);
    requireOk(response);
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  /** Read a response body as a stream and stop at maxBytes, cancelling the
   * reader so a huge file never lands in memory whole. */
  async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
    const body = response.body;
    if (body === null) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.byteLength > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const room = maxBytes - total;
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room));
        total = maxBytes;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    if (total >= maxBytes) {
      await reader.cancel().catch(() => undefined);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  async function search(q: FileSearch): Promise<FileRow[]> {
    // Graph search filter: single quotes doubled, then the text percent-encoded.
    const text = encodeURIComponent((q.text ?? "").replaceAll("'", "''"));
    const params = new URLSearchParams();
    params.set("$top", String(SEARCH_TOP));
    params.set("$select", "id,name,size,file,lastModifiedDateTime,parentReference");
    const json = await getJson(`/root/search(q='${text}')?${params.toString()}`);
    const listed = Array.isArray((json as { value?: unknown })?.value)
      ? ((json as { value: unknown[] }).value as GraphDriveItem[])
      : [];
    const rows: FileRow[] = [];
    for (const entry of listed.slice(0, SEARCH_TOP)) {
      // Folders and any item without the file facet drop out of the listing.
      if (typeof entry.file !== "object" || entry.file === null) continue;
      const id = str(entry.id);
      if (id === "") continue;
      const name = str(entry.name);
      const parentPath = parentPathOf(entry.parentReference);
      const parsedSize = Number(entry.size);
      rows.push({
        id,
        name,
        path: parentPath === null ? null : `${parentPath}/${name}`,
        type: str(entry.file.mimeType) || "application/octet-stream",
        modified: str(entry.lastModifiedDateTime),
        size: Number.isFinite(parsedSize) ? parsedSize : 0,
      });
    }
    return rows;
  }

  async function read(id: string, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }> {
    const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;
    const itemId = encodeURIComponent(id);
    const params = new URLSearchParams();
    params.set("$select", "id,name,size,file,folder");
    const meta = (await getJson(`/items/${itemId}?${params.toString()}`)) as GraphDriveItem | null;
    if (meta === null) throw new FileError("failed");
    if (meta.folder !== undefined && meta.folder !== null) throw new FileError("unsupported");
    const declared = Number(meta.size);
    if (Number.isFinite(declared) && declared > maxBytes - 1) throw new FileError("too_large");
    const name = str(meta.name);
    const type = str(meta.file?.mimeType) || "application/octet-stream";
    // The content endpoint redirects to the bits; fetch follows it.
    const response = await get(`/items/${itemId}/content`);
    requireOk(response);
    const bytes = await readCapped(response, maxBytes);
    return { bytes, type, name };
  }

  async function guard<T>(work: () => Promise<T>): Promise<T> {
    if (closed) throw new FileError("not_connected");
    try {
      return await work();
    } catch (err) {
      // Kinds cross the seam as they are; anything else is a plain failure.
      if (err instanceof FileError) throw err;
      throw new FileError("failed");
    }
  }

  return {
    search: (q) => guard(() => search(q)),
    read: (id, opts) => guard(() => read(id, opts)),
    async close(): Promise<void> {
      closed = true;
    },
  };
}
