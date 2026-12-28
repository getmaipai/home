import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { CODE_AGENT_MANIFEST, createPiAgent } from "@/lib/codingPi";
import { createCodingSession } from "@/lib/codingSessions";
import { createTurnHost, markSessionTainted, pendingRequestsFor } from "@/lib/codingBridge";
import { setHouseholdSettingValue } from "@/lib/settings";
import { startRig, input, owner, settled } from "./codingRig";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

const line = (v: unknown) => JSON.stringify(v) + "\n";
const blocked = (tool: "write" | "bash", key: string) => line({ type: "tool_execution_end", toolName: tool, args: tool === "write" ? { path: key } : { command: key }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify(tool === "write" ? { tool, path: key } : { tool, command: key })}` }] } });
const commandRan = line({ type: "tool_execution_end", toolName: "bash", args: { command: "curl x" }, result: { content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } } });

/** Each pi pass plays the next script; `realpath` answers come from `links`. */
function scripted(passes: ((pass: number) => string)[], links: Record<string, string> = {}, disk?: string) {
  const pi: ExecInput[] = []; let n = 0;
  const sandbox = {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i: ExecInput): AsyncIterable<ExecChunk> => (async function* () {
      if (i.argv.join(" ") === "pi --version") { yield { stream: "stdout", text: `${CODE_AGENT_MANIFEST.pi}\n` }; yield { exit: 0 }; return; }
      if (i.argv[0] === "test" && i.argv[1] === "-x") { const p = i.argv[i.argv.length - 1]!; const ok = disk ? await Bun.$`test -x ${p.replace(/^\/workspace/, disk)}`.nothrow().quiet().then((r) => r.exitCode === 0) : false; yield { exit: ok ? 0 : 1 }; return; }
      if (i.argv[0] === "test") { const p = i.argv[i.argv.length - 1]!; const ok = disk ? await Bun.$`test -f ${p.replace(/^\/workspace/, disk)}`.nothrow().quiet().then((r) => r.exitCode === 0) : !/^\/workspace\/(src|\.)?$/.test(p); yield { exit: ok ? 0 : 1 }; return; }
      if (i.argv[0] === "realpath" && disk) {
        // A real directory stands in for /workspace, so the symlinks are real ones and the real realpath follows them.
        const p = i.argv[i.argv.length - 1]!; const real = (await Bun.$`realpath ${p.replace(/^\/workspace/, disk)}`.nothrow().text()).trim() || p.replace(/^\/workspace/, disk);
        const back = real.startsWith(realpathSync(disk)) ? real.replace(realpathSync(disk), "/workspace") : real; yield { stream: "stdout", text: `${back}\n` }; yield { exit: 0 }; return;
      }
      if (i.argv[0] === "realpath") { const p = i.argv[i.argv.length - 1]!; yield { stream: "stdout", text: `${links[p] ?? p}\n` }; yield { exit: 0 }; return; }
      pi.push(i); const text = passes[Math.min(n, passes.length - 1)]!(n); n++;
      if (text) yield { stream: "stdout", text }; yield { exit: 0 };
    })(),
  } as unknown as ExecSandbox;
  return { sandbox, pi };
}
const approvalOf = (i: ExecInput) => JSON.parse(i.env!.MAIPAI_APPROVAL!) as { mode: string; allowWrites: boolean; allowCommands: boolean; grants: { tool: string; key: string }[] };

async function run(over: { disk?: string; passes: ((pass: number) => string)[]; links?: Record<string, string>; between?: (sessionId: string, personId: string) => void; network?: "hosts" }) {
  rig = startRig();
  const who = owner(); const sbx = scripted(over.passes.map((p) => (n) => { if (n > 0) over.between?.(session.id, who.id); return p(n); }), over.links, over.disk);
  const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
  const session = createCodingSession(who, input({ mode: "unattended", confirm: "allow", ...(over.network ? { network: { policy: over.network, hosts: ["registry.example.com"] } } : {}) }) as never);
  const abort = new AbortController();
  const host = createTurnHost({ sessionId: session.id, personId: who.id, signal: abort.signal });
  const turn = agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal: abort.signal, host }).catch(() => undefined);
  await settled(); await settled();
  const pending = pendingRequestsFor(who.id, session.id); const passes = sbx.pi.slice();
  abort.abort(); await turn;
  return { pi: passes, pending, who, session };
}

describe("an unattended coding run decides each edit and command as it is asked", () => {
  test("an adult's edit inside the workspace goes ahead with no card, and the next pass holds its single-use grant", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/src/a.ts"), () => line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "done" } })] });
    expect(approvalOf(r.pi[0]!)).toMatchObject({ mode: "ask", allowWrites: false, allowCommands: false });
    expect(r.pending).toEqual([]);
    expect(approvalOf(r.pi[1]!).grants).toEqual([{ tool: "write", key: "/workspace/src/a.ts" }]);
  });
  for (const command of ["ls", "ls -la", "cat README", "cat README.md", "git status", "pwd", "grep -n needle src/a.ts", "touch .env", "rm -rf .git", "sh -c 'echo x > .env'", "ls; rm x", "cat a > b", "ls $(touch x)", "git commit -am x", "git checkout -- .", "find . -delete", "find . -exec rm {} +", "bun test", "bun install", "python3 -c 'open(\"x\",\"w\")'", "cat ../../etc/passwd", "ls | tee out", "git status\ntouch x", "echo x >> y", "ls `touch x`", "tar xf a.tar", "chmod -R 777 .git", "rg --pre cat hi", "file -C -m o3", "find . -fprint0 out", "find . -name x", "cat /etc/hosts", "git diff --no-index /etc/hosts /dev/null", "git blame --contents /etc/hosts a.txt", "tail -f a.txt", "tail -F a.txt", "cat /proc/self/environ", "git -c core.pager=x log", "git log --output=x", "ls\u00a0-la", "tree -o out.txt", "tree -R", "tree", "ls -R", "ls -L link", "ls -lR", "grep -R x .", "grep -r x .", "diff -r . link", "tail --fol a", "tail --fo a", "tail --retr a", "head --lines=1 a", "cat --number a", "cat .env", "cat .git/config", "grep x .git/config", "cat credentials.json", "cat app/.env.local", "cat secrets/key.txt", "git show HEAD:.env", "git show HEAD:.git/config", "git show :0:.env", "git log -p", "git show HEAD", "git diff", "git diff --cached", "git log --oneline", "git log refs/stash", "git show HEAD:a:b", "git show HEAD:src/a.ts", "git status a:b", "git status HEAD", "git ls-files a:b", "git ls-files ..", "diff -u a b", "diff a b", "cat src", "cat .", "head -n 3 src", "wc -l src", "grep -n x src", "ls link/..", "git status -s", "git status -sb", "git status", "git ls-files", "git ls-files src/a.ts", "cat prod.env", "cat wp-config.php", "cat client_secret.json", "cat db_credentials.json", "cat token.txt", "cat kubeconfig", "cat app/Passwords.txt", "cat keys/a.txt", "cat src/AUTH.ts", "cat certs/a.txt", "grep -n x prod.env", "cat", "git log --follow x", "git status --ignored -u"]) {
    test(`the command "${command.replace(/\n/g, "\\n")}" is held for the person`, async () => {
      const r = await run({ passes: [() => blocked("bash", command), () => ""] });
      expect(r.pending).toHaveLength(1); expect(r.pi).toHaveLength(1);
    });
  }
  test("a file with the executable bit is held", async () => {
    const disk = mkdtempSync(join(tmpdir(), "unattended-x-")); writeFileSync(join(disk, "tool"), "#!/bin/sh\n", { mode: 0o755 }); writeFileSync(join(disk, "plain.txt"), "x", { mode: 0o644 });
    const held = await run({ disk, passes: [() => blocked("write", "/workspace/tool"), () => ""] });
    expect(held.pending).toHaveLength(1);
    const free = await run({ disk, passes: [() => blocked("write", "/workspace/plain.txt"), () => ""] });
    expect(free.pending).toEqual([]);
  });
  test("after 50 edits by itself in one run, every further edit asks", async () => {
    const edits = Array.from({ length: 51 }, (_, i) => () => blocked("write", `/workspace/src/f${i}.ts`));
    const r = await run({ passes: [...edits, () => ""] });
    expect(r.pi).toHaveLength(51); expect(r.pending).toHaveLength(1);
  });
  describe("with real symlinks on disk", () => {
    const outside = mkdtempSync(join(tmpdir(), "unattended-out-")); writeFileSync(join(outside, "x.txt"), "outside");
    const disk = mkdtempSync(join(tmpdir(), "unattended-ws-")); mkdirSync(join(disk, "src")); writeFileSync(join(disk, "src", "a.ts"), "ok");
    symlinkSync(outside, join(disk, "link")); symlinkSync(join(outside, "x.txt"), join(disk, "peek.txt")); symlinkSync(join(disk, "src", "a.ts"), join(disk, "alias.ts"));
    test("an edit through a link that points out is held", async () => {
      const r = await run({ disk, passes: [() => blocked("write", "/workspace/peek.txt"), () => ""] });
      expect(r.pending).toHaveLength(1);
    });
  });
  for (const path of ["/workspace/.git/config", "/workspace/.env", "/workspace/.env.local", "/workspace/deploy/id_rsa", "/workspace/certs/site.pem", "/workspace/.github/workflows/x.yml", "/workspace/app/credentials.json", "/workspace/secrets/x.txt", "/workspace/package.json", "/workspace/Makefile", "/workspace/scripts/run.sh", "/workspace/tests/conftest.py", "/workspace/setup.py", "/workspace/pyproject.toml", "/workspace/tox.ini", "/workspace/husky/pre-commit", "/workspace/hooks/post-merge", "/workspace/Dockerfile", "/workspace/docker-compose.yml", "/workspace/build.ps1", "/workspace/a.bat", "/workspace/a.cmd", "/workspace/Rakefile", "/workspace/justfile", "/workspace/build.gradle.kts", "/workspace/pom.xml", "/workspace/CMakeLists.txt", "/workspace/src/~a.ts", "/workspace/src/$HOME.ts", "/workspace/src/`x`.ts", "/workspace/@scope/a.ts", "/workspace/src/50%.ts", "/workspace/prod.env", "/workspace/wp-config.php", "/workspace/client_secret.json", "/workspace/db_credentials.json", "/workspace/token.txt", "/workspace/kubeconfig", "/workspace/api/Auth.ts", "/workspace/config", "/etc/passwd", "/workspaces/other/a.ts", "/data/maipai/hub.db", "/workspace"]) {
    test(`an edit to ${path} is held for the person, not made by itself`, async () => {
      const r = await run({ passes: [() => blocked("write", path), () => ""] });
      expect(r.pending).toHaveLength(1); expect(r.pi).toHaveLength(1);
    });
  }
  test("a symlink inside the workspace that points out of it is held", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/link/a.ts"), () => ""], links: { "/workspace/link/a.ts": "/etc/cron.d/a.ts" } });
    expect(r.pending).toHaveLength(1);
  });
  test("a symlink to a protected file inside the workspace is held", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/notes.txt"), () => ""], links: { "/workspace/notes.txt": "/workspace/.git/HEAD" } });
    expect(r.pending).toHaveLength(1);
  });
  test("a session that read outside content before the run holds both edits and commands", async () => {
    for (const blockedCall of [blocked("write", "/workspace/a.ts"), blocked("bash", "git status")]) {
      rig = startRig(); const who = owner(); const sbx = scripted([() => blockedCall]);
      const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
      const session = createCodingSession(who, input({ mode: "unattended", confirm: "allow" }) as never); markSessionTainted(session.id);
      const abort = new AbortController(); const host = createTurnHost({ sessionId: session.id, personId: who.id, signal: abort.signal });
      const turn = agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal: abort.signal, host }).catch(() => undefined);
      await settled(); await settled(); expect(pendingRequestsFor(who.id, session.id)).toHaveLength(1); abort.abort(); await turn; rig.restore();
    }
  });
  test("outside content seen between two edits of one turn holds the second edit and the next command", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/a.ts"), () => blocked("write", "/workspace/b.ts"), () => ""], between: (sid) => { if (!pendingTainted) { pendingTainted = true; markSessionTainted(sid); } } });
    pendingTainted = false;
    expect(r.pi).toHaveLength(2); expect(r.pending).toHaveLength(1);
    const c = await run({ passes: [() => blocked("write", "/workspace/a.ts"), () => blocked("bash", "git status"), () => ""], between: (sid) => { if (!pendingTainted) { pendingTainted = true; markSessionTainted(sid); } } });
    pendingTainted = false;
    expect(c.pi).toHaveLength(2); expect(c.pending).toHaveLength(1);
  });
  test("with a household site list, a command that ran counts as outside content even if the session asked for no network", async () => {
    rig = startRig(); setHouseholdSettingValue("coding.network_allowlist", "registry.example.com");
    const who = owner(); const sbx = scripted([() => commandRan + blocked("write", "/workspace/a.ts")]);
    const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
    const session = createCodingSession(who, input({ mode: "unattended", confirm: "allow" }) as never);
    const abort = new AbortController(); const host = createTurnHost({ sessionId: session.id, personId: who.id, signal: abort.signal });
    const turn = agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal: abort.signal, host }).catch(() => undefined);
    await settled(); await settled(); expect(pendingRequestsFor(who.id, session.id)).toHaveLength(1); abort.abort(); await turn;
  });
  test("with the network on, a command that ran counts as outside content: the next edit is held", async () => {
    const r = await run({ network: "hosts", passes: [() => commandRan + blocked("write", "/workspace/a.ts"), () => ""] });
    expect(r.pending).toHaveLength(1);
  });
});

let pendingTainted = false;

describe("only an adult who may use Code gets an unattended run to act by itself", () => {
  for (const role of ["teen", "child", "guest"] as const) {
    test(`a person who became a ${role} after starting is asked for every edit`, async () => {
      const r = await run({ passes: [() => blocked("write", "/workspace/first.ts"), () => blocked("write", "/workspace/a.ts"), () => ""], between: (_s, personId) => { db.update(people).set({ role }).where(eq(people.id, personId)).run(); } });
      // A guest is refused outright (no card to answer); the others wait for the person. Either way nothing is granted.
      if (role === "guest") expect(r.pi.flatMap((p) => approvalOf(p).grants).some((g) => g.key === "/workspace/a.ts")).toBe(false);
      else expect(r.pending).toHaveLength(1);
    });
  }
  test("a teen's command is asked too", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/first.ts"), () => blocked("bash", "git status")], between: (_s, personId) => { db.update(people).set({ role: "teen" }).where(eq(people.id, personId)).run(); } });
    expect(r.pending).toHaveLength(1);
  });
  test("an adult after the household turned Coding off is asked", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/first.ts"), () => blocked("write", "/workspace/a.ts")], between: () => setHouseholdSettingValue("coding.enabled", false) });
    expect(r.pending).toHaveLength(1);
  });
  test("a disabled person is asked", async () => {
    const r = await run({ passes: [() => blocked("write", "/workspace/first.ts"), () => blocked("write", "/workspace/a.ts")], between: (_s, personId) => { db.update(people).set({ enabled: false }).where(eq(people.id, personId)).run(); } });
    expect(r.pending).toHaveLength(1);
  });
  test("a teen who starts the turn is never offered edits by itself", async () => {
    rig = startRig(); const who = owner(); const sbx = scripted([() => blocked("write", "/workspace/a.ts")]);
    const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
    const session = createCodingSession(who, input({ mode: "unattended", confirm: "allow" }) as never);
    db.update(people).set({ role: "teen" }).where(eq(people.id, who.id)).run();
    const abort = new AbortController(); const host = createTurnHost({ sessionId: session.id, personId: who.id, signal: abort.signal });
    const turn = agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal: abort.signal, host }).catch(() => undefined);
    await settled(); await settled();
    expect(approvalOf(sbx.pi[0]!)).toMatchObject({ mode: "ask", allowWrites: false, allowCommands: false });
    expect(pendingRequestsFor(who.id, session.id)).toHaveLength(1); abort.abort(); await turn;
  });
});
