// Intent: CODE-08 end-state prep, shared guard for the two read-only scripts (code08-dup-check.ts, code08-archive.ts). Not run on live-shaped data.
import { existsSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

export const NOT_RUN_NOTE = "not run on live-shaped data";

/** The installed hub's folder; the scripts refuse any path inside it. MAIPAI_LIVE_INSTALL_ROOT moves it (the install scripts use the same name). */
export function liveInstallRoot(env: Record<string, string | undefined> = process.env): string {
  return env.MAIPAI_LIVE_INSTALL_ROOT || "/usr/local/maipai-home";
}

function real(path: string): string {
  let p = resolve(path);
  // Resolve the deepest existing ancestor so a symlink into the live folder is caught even for a path that does not exist yet.
  const tail: string[] = [];
  while (!existsSync(p) && p !== resolve(p, "..")) { tail.unshift(p.slice(resolve(p, "..").length + 1)); p = resolve(p, ".."); }
  return resolve(realpathSync(p), ...tail);
}

/** Throws when `path` is the live hub's folder or anything inside it. There is no default path: the caller must name one. */
export function refuseLivePath(path: string, what: string, env: Record<string, string | undefined> = process.env): string {
  if (!path) throw new Error(`${what}: a path is required (there is no default, so the live data folder is never picked by accident).`);
  const target = real(path);
  const live = real(liveInstallRoot(env));
  if (target === live || target.startsWith(live + sep)) throw new Error(`${what}: ${target} is inside the installed hub (${live}). Run this on a copy of the database outside it.`);
  return target;
}
