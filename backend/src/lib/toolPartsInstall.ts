// TOOLS-AUTO-01: a Stack tools part the Stack plans as required or recommended (SponsorSieve, the song tools)
// installs itself once the speech models are on this computer. beginInstall only requests a fixed few parts
// during the first install, so a part added by a later Stack never arrived on a hub that was already set up.
// Rules: never before a voice model has landed (chat and voice come first), each part is requested once per
// hub (a person who removes it later is not overruled), a licence needing a yes is left to the person, and a
// failure is the Stack's Repairs item, not a retry loop here. Progress rides the install strip (component.install jobs).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "@/lib/paths";
import { isStackConfigured } from "@/lib/stackEngine";
import { installStackComponent, listStackComponents, type StackComponent, type StackComponentList } from "@/lib/stackComponents";
import { resetInstallStatusCache } from "@/lib/installStatus";
import { makeDir } from "@/lib/classFolders";

const RECORD = () => join(dataDir, "tool-parts-requested.json");

function readRequested(): string[] {
  try { const value = JSON.parse(readFileSync(RECORD(), "utf8")); return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
}
function writeRequested(ids: string[]): void {
  makeDir(dirname(RECORD()), { recursive: true });
  writeFileSync(RECORD(), JSON.stringify(ids));
}

/** The parts to request now: tools group, planned required or recommended, not installed, not asked for before, installable, no licence waiting for a yes. Empty until a speech model is installed and none is still downloading. */
export function toolPartsToInstall(list: StackComponentList, already: readonly string[]): StackComponent[] {
  const voice = list.components.filter((part) => part.group === "voice");
  if (!voice.some((part) => part.state === "installed") || voice.some((part) => part.state === "installing")) return [];
  return list.components.filter((part) =>
    part.group === "tools" && part.kind === "model" && (part.plan_need === "required" || part.plan_need === "recommended")
    && part.state === "notInstalled" && part.can_install && part.requirement !== "unsupported"
    && !(part.licence && !part.licence.accepted_at) && !already.includes(part.id));
}

export interface ToolPartsDeps { configured: () => boolean; list: () => Promise<StackComponentList>; install: (id: string) => Promise<unknown>; read: () => string[]; write: (ids: string[]) => void }
const live: ToolPartsDeps = { configured: isStackConfigured, list: listStackComponents, install: installStackComponent, read: readRequested, write: writeRequested };

/** The scheduler job body. Returns the ids it asked the Stack to install. A Stack that cannot answer is skipped quietly; the next tick tries again. */
export async function installPlannedToolParts(deps: ToolPartsDeps = live): Promise<string[]> {
  if (!deps.configured()) return [];
  let list: StackComponentList;
  try { list = await deps.list(); } catch { return []; }
  const done = deps.read();
  const started: string[] = [];
  for (const part of toolPartsToInstall(list, done)) {
    try { await deps.install(part.id); started.push(part.id); } catch { /* not recorded: tried again next tick */ }
  }
  if (started.length) { deps.write([...done, ...started]); resetInstallStatusCache(); }
  return started;
}
