/** FILES-READ-01 part B: the Google Drive adapter over plain REST fetch behind
 * the FileSession seam, modeled on googleRest.ts. One fixed origin, an injected
 * fetch, GET only, no SDK. The token source is consulted before every request
 * and never cached here. Errors crossing the seam are a FileError whose message
 * is only the kind string: never a token, never response text, no logs. */

import { MAIL_ATTACH_MAX_BYTES } from "./mailAttachExtract";
import type { TokenSource } from "./mailSession";
import { FileError, type FileRow, type FileSearch, type FileSession } from "./fileSession";

/** The narrow OAuth scope Home asks Google for at link time: read-only Drive. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

/** The only origin this adapter ever calls. */
const DRIVE_BASE = "https://www.googleapis.com/drive/v3";

const SEARCH_PAGE_SIZE = 10;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = MAIL_ATTACH_MAX_BYTES + 1;
/** Folder lookups per row before the chain counts as too deep. */
const MAX_FOLDER_DEPTH = 6;

/** Google-native types and the text format they export as. Anything else under
 * application/vnd.google-apps.* has no text form Home reads. */
const NATIVE_EXPORTS: Record<string, string> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.presentation": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
};

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Escape a search phrase for the Drive `q` fullText clause: backslashes are
 * doubled first, then single quotes get a backslash. */
function escapeQueryText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

interface DriveFileJson {
  id?: unknown;
  name?: unknown;
  mimeType?: unknown;
  modifiedTime?: unknown;
  size?: unknown;
  parents?: unknown;
}

interface DriveFolder {
  name: string;
  parents: string[];
}

export async function openDriveSession(deps: {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
}): Promise<FileSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  // Folder id -> its name and parents, filled by search as paths resolve.
  const folders = new Map<string, DriveFolder>();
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
      return await doFetch(`${DRIVE_BASE}${path}`, {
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

  /** One folder's name and parents, cached per session by folder id. Returns
   * null when the lookup fails, which leaves the row's path unresolved. */
  async function lookupFolder(id: string): Promise<DriveFolder | null> {
    const cached = folders.get(id);
    if (cached !== undefined) return cached;
    let json: unknown;
    try {
      json = await getJson(`/files/${encodeURIComponent(id)}?fields=id%2Cname%2Cparents`);
    } catch (err) {
      // An unresolvable folder is a null path, not a failed search.
      if (err instanceof FileError && err.kind === "failed") return null;
      throw err;
    }
    const file = (json ?? {}) as DriveFileJson;
    const name = str(file.name);
    if (name === "") return null;
    const parents = Array.isArray(file.parents) ? (file.parents as unknown[]).map(String) : [];
    const folder: DriveFolder = { name, parents };
    folders.set(id, folder);
    return folder;
  }

  /** Walk `parents[0]` up to MAX_FOLDER_DEPTH levels. The top folder (the one
   * with no parents) names the drive, not a folder, so it drops out. Any
   * failed lookup or over-long chain leaves the path null. */
  async function resolvePath(name: string, parents: string[]): Promise<string | null> {
    if (parents.length === 0) return `/${name}`;
    const names: string[] = [];
    let cursor: string | undefined = parents[0];
    let depth = 0;
    while (cursor !== undefined && cursor !== "") {
      if (depth >= MAX_FOLDER_DEPTH) return null;
      const folder = await lookupFolder(cursor);
      if (folder === null) return null;
      depth += 1;
      // A folder with no parents is the drive itself: never part of the path.
      if (folder.parents.length === 0) break;
      names.unshift(folder.name);
      cursor = folder.parents[0];
    }
    const foldersPart = names.length > 0 ? `/${names.join("/")}` : "";
    return `${foldersPart}/${name}`;
  }

  async function search(q: FileSearch): Promise<FileRow[]> {
    const params = new URLSearchParams();
    const text = q.text ?? "";
    const query = text === ""
      ? "trashed = false"
      : `trashed = false and fullText contains '${escapeQueryText(text)}'`;
    params.set("q", query);
    params.set("pageSize", String(SEARCH_PAGE_SIZE));
    params.set("orderBy", "modifiedTime desc");
    params.set("fields", "files(id,name,mimeType,modifiedTime,size,parents)");
    const json = await getJson(`/files?${params.toString()}`);
    const listed = Array.isArray((json as { files?: unknown })?.files)
      ? ((json as { files: unknown[] }).files as DriveFileJson[])
      : [];
    const rows: FileRow[] = [];
    for (const entry of listed.slice(0, SEARCH_PAGE_SIZE)) {
      const id = str(entry.id);
      if (id === "") continue;
      const name = str(entry.name);
      const parents = Array.isArray(entry.parents) ? (entry.parents as unknown[]).map(String) : [];
      const rawSize = str(entry.size);
      const parsedSize = Number(rawSize);
      const size = rawSize !== "" && Number.isFinite(parsedSize) ? parsedSize : 0;
      rows.push({
        id,
        name,
        path: await resolvePath(name, parents),
        type: str(entry.mimeType),
        modified: str(entry.modifiedTime),
        size,
      });
    }
    return rows;
  }

  async function read(id: string, opts?: { maxBytes?: number }): Promise<{ bytes: Uint8Array; type: string; name: string }> {
    const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;
    const meta = (await getJson(`/files/${encodeURIComponent(id)}?fields=id%2Cname%2CmimeType%2Csize`)) as DriveFileJson | null;
    const name = str(meta?.name);
    const mimeType = str(meta?.mimeType);
    if (name === "" || mimeType === "") throw new FileError("failed");
    const declared = Number(str(meta?.size));
    if (Number.isFinite(declared) && declared > maxBytes - 1) throw new FileError("too_large");

    let path: string;
    let type: string;
    const native = NATIVE_EXPORTS[mimeType];
    if (native !== undefined) {
      type = native;
      path = `/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(native)}`;
    } else if (mimeType.startsWith("application/vnd.google-apps.")) {
      throw new FileError("unsupported");
    } else {
      type = mimeType;
      path = `/files/${encodeURIComponent(id)}?alt=media`;
    }
    const response = await get(path);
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
