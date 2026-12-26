// OPS-03: the engine build each engine ran before its last applied update, kept on the hub so "Go back" survives a
// reload and a restart. The Stack names the previous build only in the apply reply, so Home writes it down then.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "@/lib/paths";
import { ClassUnavailableError, makeDir } from "@/lib/classFolders";

function file(): string {
  return join(dataDir, "updates", "engine-previous.json");
}

function readAll(): Record<string, string> {
  try {
    if (!existsSync(file())) return {};
    const parsed: unknown = JSON.parse(readFileSync(file(), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [name, tag] of Object.entries(parsed)) if (typeof tag === "string" && tag !== "") out[name] = tag;
    return out;
  } catch {
    return {};
  }
}

// Called after the Stack already applied or rolled back the engine, so a records folder that is away (its drive is not
// connected, or it is being moved) must not turn that finished request into an error: only the "Go back" note is lost.
function writeAll(all: Record<string, string>): void {
  try {
    makeDir(dirname(file()), { recursive: true });
  } catch (error) {
    if (error instanceof ClassUnavailableError) return;
    throw error;
  }
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(all));
  renameSync(tmp, file());
}

/** Record the build an engine ran before an applied update. */
export function rememberEnginePrevious(name: string, previous: string): void {
  writeAll({ ...readAll(), [name]: previous });
}

/** Forget an engine's previous build (after a rollback, which has nowhere further back to go). */
export function forgetEnginePrevious(name: string): void {
  const all = readAll();
  if (!(name in all)) return;
  delete all[name];
  writeAll(all);
}

/** The build to go back to, or null when none is recorded or it is the build already running. */
export function enginePrevious(name: string, installed: string | null): string | null {
  const tag = readAll()[name] ?? null;
  return tag !== null && tag !== installed ? tag : null;
}
