// The one walk that refuses a link in any part of a path, used by the hub's projects folder (lib/codingImportRoots.ts) and by the computer helper
// (helper/src/folders.ts). Node built-ins only, so the helper can import it.
import { lstatSync } from "node:fs";
import { join } from "node:path";

export type NoLinkWalk = { ok: true; dir: string } | { ok: false; why: "missing" | "link" | "not_folder" };

export function walkNoLinks(root: string, parts: string[]): NoLinkWalk {
  let dir = root;
  for (const part of parts) {
    if (!part) continue;
    const next = join(dir, part);
    let st;
    try { st = lstatSync(next); } catch { return { ok: false, why: "missing" }; }
    if (st.isSymbolicLink()) return { ok: false, why: "link" };
    if (!st.isDirectory()) return { ok: false, why: "not_folder" };
    dir = next;
  }
  return { ok: true, dir };
}
