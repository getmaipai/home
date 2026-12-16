// CODE-ATTACH-01 (handoff copy): "Continue on your computer" downloads the redacted transcript and the committed patch. Gated like every Code call; nothing syncs back.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __allowFileRemotesForTests, cloneIntoWorkspace } from "@/lib/gitHost";
import { gitCredentialFor, storeConnection } from "@/lib/gitConnections";
import { createCodingSession } from "@/lib/codingSessions";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionHandoff } from "@/lib/codingHandoff";
import { input, owner, person, startRig } from "./codingRig";

let base = ""; let rig: ReturnType<typeof startRig>;
const env = (home: string) => ({ PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Willow", GIT_AUTHOR_EMAIL: "w@example.com", GIT_COMMITTER_NAME: "Willow", GIT_COMMITTER_EMAIL: "w@example.com" });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env(base), encoding: "utf8" });
beforeEach(() => { rig = startRig(); base = mkdtempSync(join(tmpdir(), "code-handoff-")); __allowFileRemotesForTests(true); __setWorkspaceRootForTests(join(base, "coding")); });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); __allowFileRemotesForTests(false); rmSync(base, { recursive: true, force: true }); });

const planted = "maipai_" + "a1B2".repeat(6);

async function ready(seedFiles: Record<string, string> = {}) {
  const a = owner(); const remote = join(base, "remote.git");
  const conn = storeConnection(a.id, "github", "github.com", { account: "willow", expiresAt: null }, "gho_" + "x".repeat(22), "test");
  git(base, "init", "--bare", "-b", "main", remote);
  const seed = join(base, "seed"); git(base, "clone", remote, seed);
  for (const [name, text] of Object.entries({ "README.md": "hi\n", ...seedFiles })) writeFileSync(join(seed, name), text);
  git(seed, "add", "-A"); git(seed, "commit", "-m", "first"); git(seed, "push", "origin", "main");
  const s = createCodingSession(a, input({ repo: { kind: "github", connection_id: conn.id, full_name: "willow/app", base_branch: "main", work_branch: "maipai/fix" } }));
  const ws = codingWorkspace(a.id, s.id); mkdirSync(join(ws, ".."), { recursive: true });
  await cloneIntoWorkspace({ personId: a.id, credential: gitCredentialFor(a.id, conn.id)!, owner: "willow", repo: "app", destination: ws, sessionBranch: "maipai/fix", remote: { url: remote } });
  const commit = () => { git(ws, "add", "-A"); git(ws, "commit", "-m", "agent change"); };
  const applied = (patch: string) => {
    const fresh = join(base, "fresh"); git(base, "clone", remote, fresh);
    const file = join(base, "handoff.patch"); writeFileSync(file, patch); git(fresh, "apply", file);
    return fresh;
  };
  return { a, s, ws, commit, applied };
}

describe("handoff", () => {
  test("the committed patch passes git apply, and uncommitted work is not in it", async () => {
    const { a, s, ws, commit, applied } = await ready();
    mkdirSync(join(ws, "src")); writeFileSync(join(ws, "src", "a.ts"), "export const a = \"é\";\n"); writeFileSync(join(ws, "README.md"), "hi there\n"); writeFileSync(join(ws, "bin.dat"), Buffer.from([0, 1, 2, 3]));
    commit();
    writeFileSync(join(ws, "loose.txt"), "not committed\n");
    const out = await sessionHandoff(a, s.id);
    expect(out.patch).not.toContain("loose.txt");
    expect(out.left_out).toEqual(["bin.dat"]);
    const fresh = applied(out.patch);
    expect(await Bun.file(join(fresh, "src", "a.ts")).text()).toBe("export const a = \"é\";\n");
    expect(await Bun.file(join(fresh, "README.md")).text()).toBe("hi there\n");
    expect(out.transcript).toContain("git apply");
    expect(out.transcript).toContain("bin.dat");
  });

  test("a planted token is removed from the transcript and the patch", async () => {
    const { a, s, ws, commit, applied } = await ready();
    writeFileSync(join(ws, "env.txt"), `key ${planted}\n`); commit();
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "please read env" }] });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "env", exit_code: 0, output: `KEY=${planted}` }] });
    const out = await sessionHandoff(a, s.id);
    expect(out.transcript).toContain("please read env");
    expect(out.transcript).not.toContain("maipai_a1B2");
    expect(out.patch).not.toContain("maipai_a1B2");
    expect(out.patch).toContain("[credential removed]");
    applied(out.patch);
  });

  test("a file whose unchanged lines hold a token is left out, so the rest still applies", async () => {
    const { a, s, ws, commit, applied } = await ready({ "old.txt": `key ${planted}\nsecond\n` });
    writeFileSync(join(ws, "old.txt"), `key ${planted}\nchanged\n`); writeFileSync(join(ws, "ok.txt"), "fine\n"); commit();
    const out = await sessionHandoff(a, s.id);
    expect(out.patch).not.toContain("maipai_a1B2");
    expect(out.left_out).toEqual(["old.txt"]);
    applied(out.patch);
  });

  test("a session with no repository still gives the transcript", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    const out = await sessionHandoff(a, s.id);
    expect(out.patch).toBe("");
    expect(out.transcript).toContain(s.title);
  });

  test("another person is refused", async () => {
    const { s } = await ready();
    await expect(sessionHandoff(owner(), s.id)).rejects.toThrow("not found");
  });

  test("a person without Code gets nothing: a child or teen with no grant, and Coding off", async () => {
    const { a, s } = await ready();
    for (const role of ["child", "teen"] as const) await expect(sessionHandoff(person(role), s.id)).rejects.toThrow("not allowed");
    setHouseholdSettingValue("coding.enabled", false);
    await expect(sessionHandoff(a, s.id)).rejects.toThrow("turned off");
  });
});
