// P2 item 12: which of the person's own instruction files the agent will read in a session's folder, and whether the person's own MCP tools are set up for
// each outside agent. The programs read these themselves (Home sends no copy). Names only: no file text, no tool names, no values.
//  - Instruction files are looked for in the session's folder only, through the link-safe lister, so a link is never followed and nothing outside the folder is named.
//  - The MCP check reads the person's own config home (never the hub operator's) just far enough to answer yes or no, then drops what it read.
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { listWorkspaceDir, WorkspacePathError } from "@/lib/workspaceFs";
import { personHomeFor } from "@/lib/codingPersonHome";

export type ContextWorker = "claude-code" | "codex";
export interface ContextFile { path: string; read_by: ContextWorker[] }
export interface McpPresence { worker: ContextWorker; present: boolean }

/** The instruction files each program loads from the working folder. Fixed list: nothing else in the folder is ever named. */
const KNOWN: { dir: string; name: string; read_by: ContextWorker[] }[] = [
  { dir: ".", name: "CLAUDE.md", read_by: ["claude-code"] },
  { dir: ".", name: "CLAUDE.local.md", read_by: ["claude-code"] },
  { dir: ".claude", name: "CLAUDE.md", read_by: ["claude-code"] },
  { dir: ".", name: "AGENTS.md", read_by: ["codex"] },
];

export async function instructionFilesIn(workspace: string): Promise<ContextFile[]> {
  const found: ContextFile[] = [];
  const listing = new Map<string, Set<string>>();
  for (const k of KNOWN) {
    if (!listing.has(k.dir)) {
      try { listing.set(k.dir, new Set((await listWorkspaceDir(workspace, k.dir)).filter((e) => e.kind === "file").map((e) => e.name))); }
      catch (e) { if (e instanceof WorkspacePathError || (e as NodeJS.ErrnoException)?.code === "ENOENT" || (e as NodeJS.ErrnoException)?.code === "ENOTDIR") listing.set(k.dir, new Set()); else throw e; }
    }
    if (listing.get(k.dir)!.has(k.name)) found.push({ path: k.dir === "." ? k.name : `${k.dir}/${k.name}`, read_by: k.read_by });
  }
  return found;
}

const CAP = 2 * 1024 * 1024;
async function readSmall(path: string): Promise<string | null> {
  try { const info = await fs.stat(path); if (!info.isFile() || info.size > CAP) return null; return await fs.readFile(path, "utf8"); } catch { return null; }
}
const hasServers = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length > 0;

/** Whether this person has set up at least one MCP tool server of their own for the program. A yes or no only. */
export async function mcpPresenceFor(personId: string, worker: ContextWorker): Promise<boolean> {
  try {
    const home = personHomeFor(personId, worker);
    if (worker === "codex") { const text = await readSmall(join(home, "config.toml")); return !!text && /^\s*\[mcp_servers\.[^\]\s]+/m.test(text); }
    for (const file of [join(home, ".claude.json"), join(home, "..", "home", ".claude.json")]) {
      const text = await readSmall(file); if (!text) continue;
      try { if (hasServers((JSON.parse(text) as Record<string, unknown>).mcpServers)) return true; } catch { /* not JSON: counts as none */ }
    }
    return false;
  } catch { return false; }
}

export async function mcpPresence(personId: string): Promise<McpPresence[]> {
  return [{ worker: "claude-code", present: await mcpPresenceFor(personId, "claude-code") }, { worker: "codex", present: await mcpPresenceFor(personId, "codex") }];
}
