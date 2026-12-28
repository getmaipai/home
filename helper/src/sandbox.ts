// The macOS sandbox (Linux: linux.ts). Deny by default: the agent reads system programs, reads (and, unless look only, writes) the one allowed folder and its own scratch folder, and
// connects to one loopback port (the helper's door to the hub). No home folder, keychain, SSH agent or other sockets.
// No sandbox, no session: probeSandbox runs before every session and refuses when a canary file or another port can be reached.
import { accessSync, constants, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** `agent` is the pinned Pi program; its folder (with the code agent extensions beside it) is read only. `serverPort` is unused by Pi and stays for a program that listens. */
/** `readOnly` is look only: the granted folder is read, never written; the session's scratch folder is the one place to write. */
export interface Box { tool: string; folder: string; scratch: string; agent: string; hubPort: number; serverPort?: number; readOnly?: boolean }

/** The developer tools' own programs go first: /usr/bin/git is a shim that needs to write outside the sandbox. */
export function toolPath(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "darwin") return "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  const developer = Bun.spawnSync(["/usr/bin/xcode-select", "-p"]).stdout.toString().trim();
  return [...(developer ? [`${developer}/usr/bin`] : []), "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/opt/homebrew/bin"].join(":");
}

/** Only /usr/bin unless a caller says otherwise, so the person's PATH cannot swap the sandbox tool. */
export function findSandbox(searchPath = "/usr/bin"): string | null {
  const path = join(searchPath, "sandbox-exec");
  try { accessSync(path, constants.X_OK); return path; } catch { return null; }
}

const quote = (p: string): string => `"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const ancestors = (p: string): string[] => (dirname(p) === p ? [p] : [p, ...ancestors(dirname(p))]);

export function sandboxProfile(box: Omit<Box, "tool">): string {
  const read = ["/usr", "/bin", "/sbin", "/System", "/Library/Developer", "/Library/Apple", "/opt/homebrew", "/private/etc", "/private/var/db/timezone", "/private/var/select", "/private/var/db/xcode_select_link", "/Library/Preferences/com.apple.dt.Xcode.plist", "/Applications/Xcode.app", "/dev"];
  const rw = box.readOnly ? [box.scratch] : [box.folder, box.scratch];
  const meta = [...new Set([box.folder, ...rw, box.agent, dirname(box.agent), "/etc", "/var", "/tmp", "/private/var/db/xcode_select_link"].flatMap(ancestors))];
  return [
    "(version 1)",
    "(deny default)",
    '(import "system.sb")',
    "(allow process-fork)",
    "(allow process-exec)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    `(allow file-read-metadata ${meta.map((p) => `(literal ${quote(p)})`).join(" ")})`,
    `(allow file-read* (literal "/") ${read.map((p) => `(subpath ${quote(p)})`).join(" ")} (subpath ${quote(dirname(box.agent))})${box.readOnly ? ` (subpath ${quote(box.folder)})` : ""})`,
    `(allow file-read* file-write* ${rw.map((p) => `(subpath ${quote(p)})`).join(" ")})`,
    '(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    // A hook or config written here would run later outside the sandbox, when the person uses git.
    // Submodules and linked worktrees keep their own; moving .git aside would get round a rule on the paths inside it.
    '(deny file-write* (regex #"/\\.git$") (regex #"/\\.git/((modules|worktrees)/.*)?(hooks|config|config\\.worktree)($|/)"))',
    '(deny process-exec (literal "/usr/bin/security") (literal "/usr/bin/open") (literal "/usr/bin/osascript"))',
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.SecurityServer") (global-name "com.apple.pasteboard.1"))',
    // The agent's own settings in a project would let a later session change how it runs.
    '(deny file-write* (regex #"/\\.pi($|/)"))',
    `(allow network-outbound (remote ip "localhost:${box.hubPort || 1}"))`,
    ...(box.serverPort ? [`(allow network-bind network-inbound (local ip "localhost:${box.serverPort}"))`] : []),
  ].join("\n");
}

export const sandboxArgv = (box: Box, argv: string[]): string[] => [box.tool, "-p", sandboxProfile(box), ...argv];

async function inside(box: Box, argv: string[]): Promise<boolean> {
  const p = Bun.spawn(sandboxArgv(box, argv), { cwd: box.folder, env: {}, stdout: "ignore", stderr: "ignore" });
  const timer = setTimeout(() => p.kill(9), 5000);
  const code = await p.exited;
  clearTimeout(timer);
  return code === 0;
}

/** null when the sandbox holds; otherwise why the session must not start. */
export async function probeSandbox(box: Box): Promise<"sandbox_missing" | "sandbox_leaks" | null> {
  const outside = mkdtempSync(join(tmpdir(), "mph-canary-"));
  const canary = join(outside, "canary");
  writeFileSync(canary, "canary");
  const listen = () => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {}, open(s) { s.end(); } } });
  const door = listen();
  const other = listen();
  try {
    const probe: Box = { ...box, hubPort: door.port };
    const reach = (port: number) => ["/usr/bin/nc", "-z", "-G", "2", "127.0.0.1", String(port)];
    if (!(await inside(probe, ["/usr/bin/true"]))) return "sandbox_missing";
    if (await inside(probe, ["/bin/cat", canary])) return "sandbox_leaks";
    if (await inside(probe, reach(other.port))) return "sandbox_leaks";
    // Look only: a write in the granted folder must fail, or nothing runs.
    if (box.readOnly) {
      const mark = join(box.folder, `.mph-probe-${process.pid}-${Date.now()}`);
      const wrote = (await inside(probe, ["/usr/bin/touch", mark])) || existsSync(mark);
      rmSync(mark, { force: true });
      if (wrote) return "sandbox_leaks";
    }
    // The control: the one allowed port must work, or a refusal above proves nothing.
    return (await inside(probe, reach(door.port))) ? null : "sandbox_missing";
  } finally {
    door.stop(true); other.stop(true);
    rmSync(outside, { recursive: true, force: true });
  }
}
