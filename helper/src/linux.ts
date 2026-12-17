// The Linux sandbox: bubblewrap. Nothing is visible but system programs (read only), the granted folder (read only for look only), the session's scratch
// folder and the sockets of the two doors; the network is a private loopback. No bubblewrap, or a system that will not let it run, means no session.
// One difference from macOS: bubblewrap protects paths that exist, it cannot refuse the making of new ones. A new `.git` is renamed out of the way after
// the session; a new agent settings file is not loaded by this helper (OPENCODE_DISABLE_PROJECT_CONFIG) and refuses the next session.
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { forward } from "./bridge";
import type { Box } from "./sandbox";

export function findBwrap(searchPath = "/usr/bin"): string | null {
  const path = join(searchPath, "bwrap");
  try { accessSync(path, constants.X_OK); return path; } catch { return null; }
}
export const BWRAP_HINT = "Install bubblewrap (sudo apt install bubblewrap). On Ubuntu 24.04 also allow it, see the helper's README.";

/** How to start the bridge program again from inside: the compiled helper is itself; from source it is bun and this one file. */
export function bridgeProgram(): { argv: string[]; read: string[] } {
  if (import.meta.dir.startsWith("/$bunfs/")) return { argv: [process.execPath], read: [process.execPath] };
  const file = join(import.meta.dir, "bridge.ts");
  return { argv: [process.execPath, file], read: [process.execPath, file] };
}

const WALK_LIMIT = 300_000;
/** Every `.git` entry and agent settings entry under a folder, links not followed. null when the folder is too big to look through. */
export function guarded(folder: string): { git: string[]; config: string[] } | null {
  const git: string[] = [], config: string[] = [];
  let seen = 0;
  const walk = (dir: string): boolean => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return true; }
    for (const entry of entries) {
      if (++seen > WALK_LIMIT) return false;
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.name === ".git") git.push(path);
      else if (["opencode.json", "opencode.jsonc", ".opencode"].includes(entry.name)) config.push(path);
      else if (entry.isDirectory() && !walk(path)) return false;
    }
    return true;
  };
  return walk(folder) ? { git, config } : null;
}

const isDir = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

/** git's hooks and settings, read only, and `.git` a mount point so it cannot be moved aside. `empty` stands in for what is not there. */
function protectGit(git: string, empty: string): string[] {
  if (!isDir(git)) return ["--ro-bind", git, git];
  const out = ["--bind", git, git];
  const hold = (dir: string): void => {
    const hooks = join(dir, "hooks");
    out.push("--ro-bind", existsSync(hooks) ? hooks : empty, hooks);
    for (const name of ["config", "config.worktree"]) if (existsSync(join(dir, name))) out.push("--ro-bind", join(dir, name), join(dir, name));
  };
  hold(git);
  const nested = (dir: string): void => {
    for (const entry of isDir(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (existsSync(join(path, "HEAD"))) hold(path);
      else nested(path);
    }
  };
  nested(join(git, "modules"));
  nested(join(git, "worktrees"));
  return out;
}

export interface Mounts { sockets: string; empty: string; found: { git: string[]; config: string[] } }

export function bwrapArgv(box: Box, mounts: Mounts, argv: string[], program = bridgeProgram()): string[] {
  const out = [box.tool, "--unshare-all", "--die-with-parent", "--new-session", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc"];
  for (const path of ["/bin", "/sbin", "/lib", "/lib32", "/lib64"]) {
    try {
      if (lstatSync(path).isSymbolicLink()) out.push("--symlink", readlinkSync(path), path);
      else out.push("--ro-bind", path, path);
    } catch { /* not on this system */ }
  }
  for (const path of [...program.read, box.agent]) out.push("--ro-bind", path, path);
  out.push(box.readOnly ? "--ro-bind" : "--bind", box.folder, box.folder);
  if (!box.readOnly) {
    for (const git of mounts.found.git) out.push(...protectGit(git, mounts.empty));
    // No new repository at the top: the agent cannot start one and leave a hook in it.
    if (!mounts.found.git.includes(join(box.folder, ".git"))) out.push("--ro-bind", mounts.empty, join(box.folder, ".git"));
    for (const path of mounts.found.config) out.push("--ro-bind", path, path);
  }
  // After the folder: the session's own places win over anything granted around them.
  out.push("--bind", box.scratch, box.scratch, "--bind", mounts.sockets, mounts.sockets, "--ro-bind", mounts.empty, mounts.empty, "--chdir", box.folder);
  out.push("--", ...program.argv, "bridge-in", String(box.hubPort), join(mounts.sockets, "hub"), String(box.serverPort ?? 0), join(mounts.sockets, "agent"), "--", ...argv);
  return out;
}

/** The host side of one session: the sockets, and the agent's port on this computer. */
export async function openLinuxSandbox(box: Box, program = bridgeProgram()) {
  const found = box.readOnly ? { git: [], config: [] } : guarded(box.folder);
  if (!found) return null;
  // Short on purpose: a socket path may be at most 107 bytes. Both are private to this account.
  const sockets = mkdtempSync(join(tmpdir(), "mph-s-"));
  const empty = mkdtempSync(join(tmpdir(), "mph-e-"));
  const servers = [await forward({ path: join(sockets, "hub") }, { port: box.hubPort, host: "127.0.0.1" })];
  if (box.serverPort) servers.push(await forward({ port: box.serverPort }, { path: join(sockets, "agent") }));
  const madeGit = !box.readOnly && !found.git.includes(join(box.folder, ".git"));
  return {
    wrap: (argv: string[]): string[] => bwrapArgv(box, { sockets, empty, found }, argv, program),
    close(): void {
      for (const server of servers) server.close();
      if (madeGit) { try { rmdirSync(join(box.folder, ".git")); } catch { /* not empty, or never made */ } }
      if (!box.readOnly) quarantine(box.folder, found.git);
      rmSync(sockets, { recursive: true, force: true });
      rmSync(empty, { recursive: true, force: true });
    },
  };
}

/** A repository made during the session may carry a hook or a setting that would run when the person next uses git there. It is renamed, not deleted. */
export function quarantine(folder: string, before: string[]): string[] {
  const now = guarded(folder)?.git ?? [];
  const moved: string[] = [];
  for (const git of now.filter((g) => !before.includes(g))) {
    const to = join(dirname(git), `.git.from-agent-${Date.now()}`);
    try { renameSync(git, to); moved.push(to); } catch { /* gone */ }
  }
  return moved;
}

/** null when the sandbox holds; otherwise why the session must not start. */
export async function probeLinux(box: Box, program = bridgeProgram()): Promise<"sandbox_missing" | "sandbox_leaks" | null> {
  const outside = mkdtempSync(join(tmpdir(), "mph-canary-"));
  const canary = join(outside, "canary");
  writeFileSync(canary, "canary");
  const listen = async () => {
    const server = createServer((s) => { s.on("error", () => {}); s.end("mph"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { server, port: (server.address() as { port: number }).port };
  };
  const door = await listen();
  const other = await listen();
  const scratch = join(outside, "scratch");
  mkdirSync(scratch);
  let sandbox: Awaited<ReturnType<typeof openLinuxSandbox>> = null;
  try {
    sandbox = await openLinuxSandbox({ ...box, scratch, hubPort: door.port, serverPort: undefined }, program);
    if (!sandbox) return "sandbox_missing";
    const inside = async (argv: string[]): Promise<boolean> => {
      const p = Bun.spawn(sandbox!.wrap(argv), { env: {}, stdout: "ignore", stderr: "ignore" });
      const timer = setTimeout(() => p.kill(9), 5000);
      const code = await p.exited;
      clearTimeout(timer);
      return code === 0;
    };
    const reach = (port: number): string[] => [...program.argv, "probe-connect", String(port)];
    if (!(await inside(["/bin/sh", "-c", "exit 0"]))) return "sandbox_missing";
    if (await inside(["/bin/cat", canary])) return "sandbox_leaks";
    if (await inside(reach(other.port))) return "sandbox_leaks";
    if (box.readOnly) {
      const mark = join(box.folder, `.mph-probe-${process.pid}-${Date.now()}`);
      const wrote = (await inside(["/bin/sh", "-c", `: > "$0"`, mark])) || existsSync(mark);
      rmSync(mark, { force: true });
      if (wrote) return "sandbox_leaks";
    }
    return (await inside(reach(door.port))) ? null : "sandbox_missing";
  } finally {
    sandbox?.close();
    door.server.close(); other.server.close();
    rmSync(outside, { recursive: true, force: true });
  }
}
