import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forward } from "../src/bridge";
import { fileKeys } from "../src/keychain";
import { bwrapArgv, findBwrap, guarded, openLinuxSandbox, probeLinux, quarantine } from "../src/linux";
import { findSandbox, toolPath, type Box } from "../src/sandbox";
import { defaultStateDir } from "../src/state";

const root = mkdtempSync(join(tmpdir(), "mph-linux-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = (...parts: string[]): string => { const path = join(root, ...parts); mkdirSync(path, { recursive: true }); return path; };
const script = (name: string, body: string): string => { const path = join(dir("bin", name), "bwrap"); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };
const box = (folder: string, tool: string, readOnly = false): Box => ({ tool, folder, scratch: dir("scratch"), agent: "/usr/bin/true", hubPort: 4100, serverPort: 0, readOnly });
const program = { argv: ["/opt/helper"], read: ["/opt/helper"] };
const has = (argv: string[], ...run: string[]): boolean => argv.some((_, i) => run.every((v, j) => argv[i + j] === v));

describe("the Linux sandbox command", () => {
  const folder = dir("project");
  dir("project", ".git", "hooks"); writeFileSync(join(folder, ".git", "config"), "[core]"); writeFileSync(join(folder, ".git", "HEAD"), "ref: x");
  dir("project", "web", ".opencode");
  const mounts = () => ({ sockets: "/tmp/s", empty: "/tmp/e", found: guarded(folder)! });

  test("is bubblewrap with its own network, ending with the helper", () => {
    const argv = bwrapArgv(box(folder, "/usr/bin/bwrap"), mounts(), ["agent", "serve"], program);
    for (const flag of ["--unshare-all", "--die-with-parent", "--new-session"]) expect(argv).toContain(flag);
    expect(argv).not.toContain("--share-net");
    expect(has(argv, "--bind", folder, folder)).toBe(true);
    expect(has(argv, "--bind", join(folder, ".git"), join(folder, ".git"))).toBe(true);
    expect(has(argv, "--ro-bind", join(folder, ".git", "hooks"), join(folder, ".git", "hooks"))).toBe(true);
    expect(has(argv, "--ro-bind", join(folder, ".git", "config"), join(folder, ".git", "config"))).toBe(true);
    expect(has(argv, "--ro-bind", join(folder, "web", ".opencode"), join(folder, "web", ".opencode"))).toBe(true);
    expect(argv.slice(-3)).toEqual(["--", "agent", "serve"]);
    expect(argv).not.toContain(process.env.HOME!);
  });

  test("look only binds the folder read only and nothing in it writable", () => {
    const argv = bwrapArgv(box(folder, "/usr/bin/bwrap", true), mounts(), ["agent"], program);
    expect(has(argv, "--ro-bind", folder, folder)).toBe(true);
    expect(has(argv, "--bind", folder, folder)).toBe(false);
    expect(has(argv, "--bind", join(folder, ".git"), join(folder, ".git"))).toBe(false);
  });

  test("a folder with no repository cannot grow one at the top", () => {
    const plain = dir("plain");
    expect(has(bwrapArgv(box(plain, "bwrap"), { sockets: "/tmp/s", empty: "/tmp/e", found: guarded(plain)! }, ["a"], program), "--ro-bind", "/tmp/e", join(plain, ".git"))).toBe(true);
  });

  test("a repository made during a session is renamed, not deleted", () => {
    const grown = dir("grown");
    const before = guarded(grown)!.git;
    writeFileSync(join(dir("grown", "sub", ".git"), "config"), "evil");
    const moved = quarantine(grown, before);
    expect(existsSync(join(grown, "sub", ".git"))).toBe(false);
    expect(readFileSync(join(moved[0]!, "config"), "utf8")).toBe("evil");
  });
});

describe("no bubblewrap, no session", () => {
  test("is not found, and neither sandbox stands in for the other", () => {
    expect(findBwrap(dir("nothing"))).toBeNull();
    expect(findSandbox(dir("nothing"))).toBeNull();
  });
  test("a bubblewrap the system will not run is refused", async () => {
    expect(await probeLinux(box(dir("p1"), script("broken", "exit 1")), program)).toBe("sandbox_missing");
  });
  test("a sandbox that holds nothing back is caught by the canary", async () => {
    const open = script("open", 'while [ "$1" != "--" ]; do shift; done; shift; while [ "$1" != "--" ]; do shift; done; shift; exec "$@"');
    expect(await probeLinux(box(dir("p2"), open), program)).toBe("sandbox_leaks");
  });
  test("the sockets of a session are private and go when it ends", async () => {
    const sandbox = (await openLinuxSandbox(box(dir("p3"), "/usr/bin/bwrap"), program))!;
    const sockets = sandbox.wrap(["a"]).find((a) => a.endsWith("/hub"))!.slice(0, -4);
    expect(statSync(sockets).mode & 0o077).toBe(0);
    sandbox.close();
    expect(existsSync(sockets)).toBe(false);
    expect(readdirSync(join(root, "p3"))).toEqual([]);
  });
});

test("the doors carry bytes through a socket and back to a port", async () => {
  const echo = createServer((s) => s.pipe(s));
  await new Promise<void>((done) => echo.listen(0, "127.0.0.1", done));
  const path = join(dir("s"), "a");
  const out = await forward({ path }, { port: (echo.address() as { port: number }).port, host: "127.0.0.1" });
  const front = await forward({ port: 0 }, { path });
  const heard = await new Promise<string>((done) => { const c = connect((front.address() as { port: number }).port, "127.0.0.1", () => c.write("hi")); c.on("data", (d) => { done(String(d)); c.destroy(); }); });
  expect(heard).toBe("hi");
  echo.close(); out.close(); front.close();
});

test("on Linux the key is a file only this account can read, and the folders are Linux's own", async () => {
  const keys = fileKeys(dir("state"));
  await keys.set("mph_secret_key_value");
  expect(await keys.get()).toBe("mph_secret_key_value");
  expect(statSync(join(root, "state", "helper-key")).mode & 0o777).toBe(0o600);
  await keys.remove();
  expect(await keys.get()).toBeNull();
  if (!process.env.MAIPAI_HELPER_HOME) expect(defaultStateDir("linux").endsWith("/maipai-helper")).toBe(true);
  expect(toolPath("linux")).not.toContain("homebrew");
});

/** With a real bubblewrap (a Linux machine or a throwaway container). Skipped on macOS. */
describe.skipIf(process.platform !== "linux" || !findBwrap())("with a real bubblewrap", () => {
  const folder = dir("real");
  mkdirSync(join(folder, ".git", "hooks"), { recursive: true }); writeFileSync(join(folder, ".git", "config"), "[core]"); writeFileSync(join(folder, "read.txt"), "ok");
  const real = (readOnly: boolean): Box => ({ ...box(folder, findBwrap()!, readOnly), serverPort: undefined });
  const run = async (readOnly: boolean, command: string): Promise<boolean> => {
    const sandbox = (await openLinuxSandbox(real(readOnly)))!;
    const code = await Bun.spawn(sandbox.wrap(["/bin/sh", "-c", command]), { env: {}, stdout: "ignore", stderr: "inherit" }).exited;
    sandbox.close();
    return code === 0;
  };

  test("the probe passes for both levels", async () => {
    expect(await probeLinux(real(true))).toBeNull();
    expect(await probeLinux(real(false))).toBeNull();
  });
  test("look only reads and cannot write", async () => {
    expect(await run(true, "cat read.txt")).toBe(true);
    expect(await run(true, "echo x > new.txt")).toBe(false);
    expect(existsSync(join(folder, "new.txt"))).toBe(false);
  });
  test("folders writes the folder, never git's hooks or settings, nor moves .git", async () => {
    expect(await run(false, "echo x > new.txt")).toBe(true);
    expect(await run(false, "echo x > .git/hooks/pre-commit")).toBe(false);
    expect(await run(false, "echo x >> .git/config")).toBe(false);
    expect(await run(false, "mv .git .git2")).toBe(false);
  });
  test("nothing outside is there and there is no network", async () => {
    writeFileSync(join(root, "outside"), "secret");
    // Each line must hold, and the command must run at all: a sandbox that never started would otherwise "pass".
    expect(await run(false, `! cat ${join(root, "outside")} && [ -z "$(ls /root /home 2>/dev/null)" ] && [ "$(wc -l < /proc/net/route)" -le 1 ]`)).toBe(true);
  });
  test("the helper reaches the agent's port and the agent reaches the hub's door, through the sockets", async () => {
    const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("from the hub") });
    const port = 41999;
    const sandbox = (await openLinuxSandbox({ ...real(false), hubPort: hub.port!, serverPort: port }))!;
    const code = "Bun.serve({ hostname: '127.0.0.1', port: " + port + ", fetch: async () => new Response(await (await fetch('http://127.0.0.1:" + hub.port + "')).text()) })";
    const agent = Bun.spawn(sandbox.wrap([process.execPath, "-e", code]), { env: {}, stdout: "ignore", stderr: "inherit" });
    let said = "";
    for (let i = 0; i < 100 && !said; i++) { said = await fetch(`http://127.0.0.1:${port}`).then((r) => r.text(), () => ""); if (!said) await Bun.sleep(100); }
    agent.kill(9); await agent.exited; sandbox.close(); hub.stop(true);
    expect(said).toBe("from the hub");
  });
});
