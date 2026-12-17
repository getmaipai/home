// The allow list. It lives only on this computer and changes only through this helper's own commands (threat P7): nothing the hub sends reaches
// these writers. The walk that refuses a link in any part is the hub's own (backend/src/lib/noLinkWalk.ts).
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve, sep } from "node:path";
import { walkNoLinks } from "../../backend/src/lib/noLinkWalk";
import type { State } from "./state";

/** macOS itself links these three into /private; they are rewritten before the walk. Any other link is refused. */
const systemPath = (p: string): string => p.replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1");
const fold = (p: string): string => p.toLowerCase();
const inside = (path: string, root: string): boolean => fold(path) === fold(root) || fold(path).startsWith(fold(root.endsWith(sep) ? root : root + sep));
const walk = (path: string) => walkNoLinks("/", path.split("/"));
const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };

function refusal(path: string, stateDir: string): string | null {
  const home = real(homedir());
  if (inside(home, path)) return "That folder holds your whole home folder. Allow one project folder inside it instead.";
  if (inside(stateDir, path) || inside(path, stateDir)) return "That folder holds the helper's own files. Pick a project folder instead.";
  const hidden = [".ssh", ".aws", ".config", ".gnupg", "Library"].map((p) => `${home}/${p}`);
  if (hidden.some((p) => inside(path, p))) return "That folder holds keys or app data. Pick a project folder instead.";
  if (["/System", "/Library", "/usr", "/bin", "/sbin", "/private/etc", "/Applications"].some((p) => inside(path, p))) return "That is a system folder. Pick a project folder instead.";
  return null;
}

export function allowFolder(state: State, input: string, name?: string): { name: string; path: string } {
  const path = systemPath(resolve(input));
  const walked = walk(path);
  if (!walked.ok) throw new Error(walked.why === "link" ? "One folder along that path is a link. Give the real folder instead." : "That folder is not there. Check the path and try again.");
  const dir = realpathSync.native(walked.dir);
  const why = refusal(dir, state.dir);
  if (why) throw new Error(why);
  const label = name ?? basename(dir);
  if (!/^[^/\\\0]{1,80}$/.test(label) || label === "." || label === "..") throw new Error("That name is not usable. Use a short name without slashes.");
  const config = state.read();
  if (config.folders.some((f) => f.name === label && f.path !== dir)) throw new Error(`A folder named "${label}" is already allowed. Pass another name after the path.`);
  state.write({ ...config, folders: [...config.folders.filter((f) => f.path !== dir), { name: label, path: dir }] });
  return { name: label, path: dir };
}

export function forgetFolder(state: State, name: string): boolean {
  const config = state.read();
  const folders = config.folders.filter((f) => f.name !== name);
  state.write({ ...config, folders });
  return folders.length !== config.folders.length;
}

/** A request names a folder by its name only. Returns the real path, or null when it is not on the list or has since become a link. */
export function resolveFolder(state: State, name: unknown): string | null {
  if (typeof name !== "string") return null;
  const entry = state.read().folders.find((f) => f.name === name);
  if (!entry) return null;
  const walked = walk(entry.path);
  if (!walked.ok || real(walked.dir) !== entry.path || refusal(entry.path, state.dir)) return null;
  return entry.path;
}

/** Whether a folder is, holds or sits inside one of these: the hub's own install and data folders, on the hub's own computer. */
export const touches = (folder: string, paths: string[]): boolean => paths.some((p) => inside(folder, real(p)) || inside(real(p), folder));
