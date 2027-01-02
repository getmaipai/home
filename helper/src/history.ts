// Restore points for a session's folder on this computer: snapshot, change list, undo and the project's tests. Every command goes through `run`, which the
// helper wraps in the sandbox. All git work uses a private index, so the person's branch, index and stash are untouched; a snapshot is a commit under
// refs/maipai/checkpoints/. Undo touches only paths the session's turns changed, and only where the file still holds what the session left there.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SNAPSHOT_EXCLUDES } from "../../backend/src/lib/codingSnapshotExcludes";
import { testCommandFor } from "../../backend/src/lib/codingTestCommand";
import { folderRead, folderSearch, folderTree, type TreeEntry } from "../../backend/src/lib/codingFolderBrowse";
import { WorkspacePathError } from "../../backend/src/lib/workspaceFs";

export interface Turn { before: string; after: string }
export interface FolderAsk { session_id: string; op: "snapshot" | "plan" | "restore" | "test" | "list" | "search" | "read"; turns?: Turn[]; path?: string; query?: string; cap?: number }
export type Run = (argv: string[], opts: { cwd: string; env: Record<string, string> }) => Promise<{ exit: number; out: string }>;
export interface FolderAnswer {
  ok: boolean; reason?: "no_repo" | "failed";
  tree?: string;
  /** Every file the turns changed, from before the first to after the last. */
  changes?: { path: string; additions: number; deletions: number; binary: boolean }[]; diff?: string; truncated?: boolean;
  /** The files an undo of these turns changes (`restore` has changed them). */
  restore?: string[];
  test?: { exit: number; command: string; output: string };
  /** The read-only looks: the entries (list, search), one file in base64 and where it really is (read), or a plain line saying why not. */
  entries?: TreeEntry[]; data?: string; resolved?: string; error?: string;
}

/** The most one `read` sends back, whatever the hub asks for. */
const READ_MAX = 10 * 1024 * 1024;

/** List, search and read of the folder: no git, no command, no write. The same link-safe walk the hub uses for its own workspaces. */
export async function folderLook(folder: string, ask: FolderAsk): Promise<FolderAnswer> {
  try {
    if (ask.op === "list") return { ok: true, ...(await folderTree(folder)) };
    if (ask.op === "search") return { ok: true, ...(await folderSearch(folder, String(ask.query ?? "").slice(0, 200))) };
    if (ask.op !== "read" || typeof ask.path !== "string") return { ok: false, reason: "failed" };
    const cap = Math.min(typeof ask.cap === "number" && ask.cap > 0 ? ask.cap : READ_MAX, READ_MAX);
    const { bytes, resolved } = await folderRead(folder, ask.path, cap);
    return { ok: true, data: bytes.toString("base64"), resolved };
  } catch (e) {
    // Only the reader's own sentences travel: anything else could name a path on this computer.
    return { ok: false, reason: "failed", error: e instanceof WorkspacePathError ? e.message : "That file could not be read on your computer. Check it is still there, then try again." };
  }
}

const TREE = /^[0-9a-f]{40,64}$/;
const DIFF_CHARS = 200_000;
type Entry = { mode: string; sha: string } | null;
const same = (a: Entry, b: Entry): boolean => a?.mode === b?.mode && a?.sha === b?.sha;

export async function folderOp(folder: string, ask: FolderAsk, run: Run): Promise<FolderAnswer> {
  const identity = { GIT_AUTHOR_NAME: "Home", GIT_AUTHOR_EMAIL: "home@localhost", GIT_COMMITTER_NAME: "Home", GIT_COMMITTER_EMAIL: "home@localhost" };
  if (ask.op === "test") return runTests(folder, run);
  const found = await run(["git", "rev-parse", "--absolute-git-dir"], { cwd: folder, env: {} });
  if (found.exit !== 0) return { ok: false, reason: "no_repo" };
  const index = join(found.out.trim(), `maipai-${randomUUID()}.index`);
  const git = async (args: string[], at = index): Promise<string> => {
    const r = await run(["git", "-c", "core.quotePath=false", "--literal-pathspecs", ...args], { cwd: folder, env: { ...identity, GIT_INDEX_FILE: at } });
    if (r.exit !== 0) throw new Error("git");
    return r.out;
  };
  // Pathspec magic (the excludes) needs literal pathspecs off.
  const spec = async (args: string[]): Promise<string> => {
    const r = await run(["git", "-c", "core.quotePath=false", ...args], { cwd: folder, env: { ...identity, GIT_INDEX_FILE: index } });
    if (r.exit !== 0) throw new Error("git");
    return r.out;
  };
  const indexes = [index];
  const snapshot = async (): Promise<string> => {
    const head = (await run(["git", "rev-parse", "-q", "--verify", "HEAD"], { cwd: folder, env: {} })).out.trim();
    await git(["read-tree", head || "--empty"]);
    await spec(["add", "-A", "--", ".", ...SNAPSHOT_EXCLUDES]);
    const tree = (await git(["write-tree"])).trim();
    const commit = (await git(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "Home restore point"])).trim();
    await git(["update-ref", `refs/maipai/checkpoints/${ask.session_id}/${tree}`, commit]);
    return tree;
  };
  /** A tree holding just these entries, so a diff of two of them shows only the session's files. */
  const treeOf = async (entries: [string, Entry][]): Promise<string> => {
    const at = `${index}.${indexes.length}`;
    indexes.push(at);
    await git(["read-tree", "--empty"], at);
    for (const [path, e] of entries) if (e) await git(["update-index", "--add", "--cacheinfo", `${e.mode},${e.sha},${path}`], at);
    return (await git(["write-tree"], at)).trim();
  };
  try {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(ask.session_id)) return { ok: false, reason: "failed" };
    if (ask.op === "snapshot") return { ok: true, tree: await snapshot() };
    const turns = ask.turns ?? [];
    if (!turns.every((t) => TREE.test(t.before) && TREE.test(t.after))) return { ok: false, reason: "failed" };
    const steps: Map<string, { before: Entry; after: Entry }>[] = [];
    for (const t of turns) {
      const raw = (await spec(["diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", t.before, t.after, "--", ".", ...SNAPSHOT_EXCLUDES])).split("\0");
      const step = new Map<string, { before: Entry; after: Entry }>();
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const [oldMode, newMode, oldSha, newSha] = raw[i]!.slice(1).split(" ");
        // A submodule is a repository of its own: never touched.
        if (oldMode === "160000" || newMode === "160000") continue;
        step.set(raw[i + 1]!, { before: oldMode === "000000" ? null : { mode: oldMode!, sha: oldSha! }, after: newMode === "000000" ? null : { mode: newMode!, sha: newSha! } });
      }
      steps.push(step);
    }
    const paths = [...new Set(steps.flatMap((s) => [...s.keys()]))].sort();
    const base: [string, Entry][] = paths.map((p) => [p, steps.find((s) => s.has(p))!.get(p)!.before]);
    const last: [string, Entry][] = paths.map((p) => [p, steps.findLast((s) => s.has(p))!.get(p)!.after]);
    const now = new Map<string, Entry>();
    for (const line of (await git(["ls-tree", "-r", "-z", "--full-tree", await snapshot()])).split("\0")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const [mode, , sha] = line.slice(0, tab).split(" ");
      now.set(line.slice(tab + 1), { mode: mode!, sha: sha! });
    }
    // Walk back turn by turn only while the file is what that turn left: an edit of the person's ends the walk, and stays.
    const targets = paths.flatMap((path): [string, Entry][] => {
      const current = now.get(path) ?? null;
      let expected = current;
      for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i]!.get(path);
        if (!step) continue;
        if (!same(expected, step.after)) break;
        expected = step.before;
      }
      return same(expected, current) ? [] : [[path, expected]];
    });
    if (ask.op === "restore") {
      for (const [path] of targets) if ((await run(["rm", "-f", "--", path], { cwd: folder, env: {} })).exit !== 0) throw new Error("rm");
      const back = targets.filter((t) => t[1]);
      if (back.length) {
        await treeOf(back);
        await git(["checkout-index", "-f", "--", ...back.map(([p]) => p)], `${index}.${indexes.length - 1}`);
      }
      return { ok: true, restore: targets.map(([p]) => p) };
    }
    const [from, to] = [await treeOf(base), await treeOf(last)];
    const diffArgs = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const changes = (await git([...diffArgs, "--numstat", "-z", from, to])).split("\0").filter(Boolean).map((line) => {
      const [added, deleted, ...path] = line.split("\t");
      return { path: path.join("\t"), additions: Number(added) || 0, deletions: Number(deleted) || 0, binary: added === "-" };
    });
    const diff = await git([...diffArgs, from, to]);
    return { ok: true, changes, diff: diff.slice(0, DIFF_CHARS), truncated: diff.length > DIFF_CHARS, restore: targets.map(([p]) => p) };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    await run(["rm", "-f", "--", ...indexes], { cwd: folder, env: {} });
  }
}

async function runTests(folder: string, run: Run): Promise<FolderAnswer> {
  let manifest = "";
  try { manifest = readFileSync(join(folder, "package.json"), "utf8"); } catch { return { ok: true }; }
  const argv = testCommandFor({ "package.json": manifest });
  if (!argv) return { ok: true };
  const r = await run(argv, { cwd: folder, env: {} });
  // 127: the runner is not reachable from the sandbox, which says nothing about the tests.
  return r.exit === 127 ? { ok: true } : { ok: true, test: { exit: r.exit, command: argv.join(" "), output: r.out.slice(-50_000) } };
}
