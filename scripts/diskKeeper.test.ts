import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sh = (cwd: string, cmd: string) => Bun.spawnSync(["bash", "-c", cmd], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const out = (r: ReturnType<typeof sh>) => r.stdout.toString() + r.stderr.toString();

// A throwaway origin, a clone ("home") and five worktrees in every state the cleaner must tell apart. Everything lives under tmpdir.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "diskkeeper-"));
  const org = join(root, "org"); mkdirSync(org);
  const origin = join(root, "origin.git");
  const home = join(org, "home");
  sh(root, `git init -q --bare -b main ${origin} && git clone -q ${origin} ${home}`);
  sh(home, `git checkout -q -b main 2>/dev/null; echo a > a && git add a && git commit -qm base && git push -q origin main`);
  const wt = (name: string, setup: string) => { sh(home, `git worktree add -q ${org}/wt-${name} -b ${name} && cd ${org}/wt-${name} && ${setup}`); return join(org, `wt-${name}`); };
  const p = {
    merged: wt("merged", `echo m > m && git add m && git commit -qm m && cd ${home} && git merge -q --ff-only merged && git push -q origin main`),
    squashed: wt("squashed", `echo s > s && git add s && git commit -qm s && git push -q origin squashed && cd ${home} && git checkout -q -b tmp && git cherry-pick -n squashed && git commit -qm squash && git checkout -q main && git merge -q --ff-only tmp && git push -q origin main`),
    pushed: wt("pushed", `echo p > p && git add p && git commit -qm p && git push -q origin pushed`),
    unpushed: wt("unpushed", `echo u > u && git add u && git commit -qm u`),
    dirty: wt("dirty", `echo d > d`),
  };
  const env = `MAIPAI_DISK_ORG=${org} MAIPAI_DISK_HOME=${root}/nohome MAIPAI_DISK_REPOS=${home} MAIPAI_DISK_LOG=${root}/log.tsv MAIPAI_DISK_ACTIVE_SECS=0 MAIPAI_DISK_KEEP=`;
  return { root, org, home, p, env, script: join(import.meta.dir, "disk-keeper.sh") };
}

test("worktrees: dry run lists safe ones, removes nothing, never offers dirty or unpushed", () => {
  const f = fixture();
  const r = out(sh(f.home, `${f.env} bash ${f.script} worktrees`));
  for (const k of ["merged", "squashed", "pushed"]) expect(r).toMatch(new RegExp(`would remove.*wt-${k}`));
  expect(r).not.toMatch(/would remove.*wt-(dirty|unpushed)/);
  expect(r).toMatch(/DIRTY.*wt-dirty/);
  expect(r).toMatch(/UNPUSHED.*wt-unpushed/);
  expect(r).toContain("git cherry");
  for (const k of Object.values(f.p)) expect(existsSync(k)).toBe(true);
  expect(existsSync(join(f.root, "log.tsv"))).toBe(false);
});

test("worktrees --apply removes only the safe ones and logs each removal; keep globs protect", () => {
  const f = fixture();
  sh(f.home, `${f.env.replace("MAIPAI_DISK_KEEP=", "MAIPAI_DISK_KEEP='*wt-pushed'")} bash ${f.script} worktrees --apply`);
  expect(existsSync(f.p.merged)).toBe(false);
  expect(existsSync(f.p.squashed)).toBe(false);
  expect(existsSync(f.p.pushed)).toBe(true);
  expect(existsSync(f.p.dirty)).toBe(true);
  expect(existsSync(f.p.unpushed)).toBe(true);
  const log = readFileSync(join(f.root, "log.tsv"), "utf8");
  expect(log).toContain("wt-merged");
  expect(log).toContain("wt-squashed");
  expect(log).not.toContain("wt-dirty");
});

test("weights: assigned models are never proposed; a finished experiment's unassigned weight goes only with --apply", () => {
  const f = fixture();
  const scratch = join(f.org, "home", "data-scratch");
  const assigned = join(scratch, "exp", "keepme-model.gguf");
  const junk = join(scratch, "exp", "junk-weights.safetensors");
  mkdirSync(join(scratch, "exp"), { recursive: true });
  for (const x of [assigned, junk]) sh(f.root, `dd if=/dev/zero of=${x} bs=1m count=2 2>/dev/null`);
  writeFileSync(join(scratch, "exp", "RESULTS.md"), "done");
  const src = join(f.root, "tiers.ts");
  writeFileSync(src, 'export const tier = "keepme-model";');
  const env = `${f.env} MAIPAI_ASSIGNED_FILES=${src} MAIPAI_SCRATCH_WEIGHTS=${f.root}/none`;
  const dry = out(sh(f.home, `${env} bash ${f.script} weights --min-mb 1 --older-days 0`));
  expect(dry).toMatch(/assigned.*keepme-model/);
  expect(dry).toMatch(/would remove.*junk-weights/);
  expect(existsSync(junk)).toBe(true);
  sh(f.home, `${env} bash ${f.script} weights --min-mb 1 --older-days 0 --apply`);
  expect(existsSync(junk)).toBe(false);
  expect(existsSync(assigned)).toBe(true);
  expect(existsSync(join(scratch, "exp", "RESULTS.md"))).toBe(true);
  expect(readFileSync(join(f.root, "log.tsv"), "utf8")).toContain("junk-weights");
});

test("weights refuses to propose anything when no assigned-model source is readable", () => {
  const f = fixture();
  expect(sh(f.home, `${f.env} MAIPAI_ASSIGNED_FILES=/nonexistent bash ${f.script} weights`).exitCode).toBe(4);
});

test("check warns past the threshold", () => {
  const r = sh(tmpdir(), `MAIPAI_DISK_WARN_PCT=0 bash ${join(import.meta.dir, "disk-keeper.sh")} check`);
  expect(r.exitCode).toBe(3);
  expect(out(r)).toContain("DISK WARNING");
});

test("scratch guard blocks a weight download outside the scratch root and allows one inside", () => {
  const guard = join(import.meta.dir, "hooks", "scratch-weights-guard.sh");
  const run = (command: string) => Bun.spawnSync(["bash", guard], { stdin: new TextEncoder().encode(JSON.stringify({ tool_input: { command } })), env: { ...process.env, MAIPAI_SCRATCH_WEIGHTS: "/tmp/sw-test-root" } });
  expect(run("hf download org/model --local-dir data-scratch/x").exitCode).toBe(2);
  expect(run("hf download org/model --local-dir /tmp/sw-test-root/x").exitCode).toBe(0);
  expect(run("ls -la").exitCode).toBe(0);
});

// Worktrees under <org>/wt whose only extra content is ignored data/ and data-scratch/ (the 2026-12-16 cleanup).
function ignoredFixture() {
  const f = fixture();
  sh(f.home, `printf 'data/\\ndata-scratch\\n.venv/\\n.env\\n' > .gitignore && git add .gitignore && git commit -qm ignore && git push -q origin main`);
  const wt = (name: string, setup: string) => {
    const dir = join(f.org, "wt", name);
    sh(f.home, `git worktree add -q ${dir} -b ${name} main && cd ${dir} && ${setup}`);
    return dir;
  };
  const bulk = `mkdir -p data data-scratch/reports .venv && echo v > .venv/v && echo db > data/hub.db && echo finding > data-scratch/reports/note.md && printf 'a\\0b' > data-scratch/blob.bin && dd if=/dev/zero bs=1m count=2 2>/dev/null | tr '\\0' x > data-scratch/big.log`;
  const t = {
    done: wt("done", bulk),
    edited: wt("edited", `${bulk} && echo change >> a`),
    ahead: wt("ahead", `${bulk} && echo z > z && git add z && git commit -qm z && git push -q origin ahead`),
    secret: wt("secret", `${bulk} && echo k > .env`),
  };
  const notes = join(f.root, "notes");
  return { ...f, t, notes, env: `${f.env} MAIPAI_CLEANUP_NOTES=${notes}` };
}

test("a merged, idle wt/ tree with ignored data folders is removed after its small text notes are archived", () => {
  const f = ignoredFixture();
  const r = out(sh(f.home, `${f.env} bash ${f.script} worktrees --merged-only --apply`));
  expect(r).toMatch(/REMOVED.*wt\/done/);
  expect(existsSync(f.t.done)).toBe(false);
  const saved = join(f.notes, "home", "done", "data-scratch");
  expect(readFileSync(join(saved, "reports", "note.md"), "utf8")).toBe("finding\n");
  expect(existsSync(join(saved, "blob.bin"))).toBe(false);
  expect(existsSync(join(saved, "big.log"))).toBe(false);
  for (const k of [f.t.edited, f.t.ahead, f.t.secret]) expect(existsSync(k)).toBe(true);
});

test("a wt/ tree whose data-scratch was just written is still active", () => {
  const f = ignoredFixture();
  const r = out(sh(f.home, `${f.env} MAIPAI_DISK_ACTIVE_SECS=3600 bash ${f.script} worktrees --merged-only --apply`));
  expect(existsSync(f.t.done)).toBe(true);
  expect(r).toMatch(/ACTIVE.*wt\/done/);
});

test("sweep removes merged wt/ trees only, never a pushed but unmerged one", () => {
  const f = ignoredFixture();
  const r = sh(f.home, `${f.env} MAIPAI_DISK_SWEEP_IDLE_SECS=0 bash ${f.script} sweep --apply`);
  expect(r.exitCode).toBe(0);
  expect(out(r)).not.toContain("unbound variable");
  expect(existsSync(f.t.done)).toBe(false);
  expect(existsSync(f.t.ahead)).toBe(true);
  expect(existsSync(f.p.pushed)).toBe(true);
});

test("esp: old build folders and managed_components are listed, removed only with --apply; fresh ones and esp-idf stay", () => {
  const root = mkdtempSync(join(tmpdir(), "diskkeeper-esp-"));
  const esp = join(root, "esp");
  sh(root, `for p in old new; do mkdir -p ${esp}/r/$p/firmware/build ${esp}/r/$p/firmware/managed_components/x; echo c > ${esp}/r/$p/firmware/build/CMakeCache.txt; echo y > ${esp}/r/$p/firmware/managed_components/x/y; echo l > ${esp}/r/$p/firmware/dependencies.lock; done
    mkdir -p ${esp}/r/old/build ${esp}/esp-idf/examples/build; echo mine > ${esp}/r/old/build/notes.txt; echo c > ${esp}/esp-idf/examples/build/CMakeCache.txt
    find ${esp}/r/old ${esp}/esp-idf -exec touch -t 202001010000 {} +`);
  const script = join(import.meta.dir, "disk-keeper.sh");
  const env = `MAIPAI_DISK_ESP=${esp} MAIPAI_DISK_LOG=${root}/log.tsv`;
  const dry = out(sh(root, `${env} bash ${script} esp --older-days 14`));
  expect(dry).toMatch(/would remove.*old\/firmware\/build$/m);
  expect(dry).toMatch(/would remove.*old\/firmware\/managed_components$/m);
  expect(dry).not.toMatch(/would remove.*(\/new\/|esp-idf|old\/build$)/m);
  expect(existsSync(join(esp, "r/old/firmware/build"))).toBe(true);
  sh(root, `${env} bash ${script} esp --older-days 14 --apply`);
  expect(existsSync(join(esp, "r/old/firmware/build"))).toBe(false);
  expect(existsSync(join(esp, "r/old/firmware/managed_components"))).toBe(false);
  expect(existsSync(join(esp, "r/old/build/notes.txt"))).toBe(true);
  expect(existsSync(join(esp, "r/new/firmware/build"))).toBe(true);
  expect(existsSync(join(esp, "esp-idf/examples/build"))).toBe(true);
});

test("abandoned experiments and orphaned uv cache holders are listed", () => {
  const root = mkdtempSync(join(tmpdir(), "diskkeeper-ab-"));
  const scratch = join(root, "org/home/data-scratch");
  sh(root, `mkdir -p ${scratch}/stale ${scratch}/finished ${scratch}/busy ${root}/uv; echo a > ${scratch}/stale/a; echo r > ${scratch}/finished/RESULTS.md; touch ${root}/uv/.lock
    find ${scratch}/stale ${scratch}/finished -exec touch -t 202001010000 {} +; echo n > ${scratch}/busy/n`);
  // a reader on a fifo nobody writes to: started from a shell that exits, so it is reparented to launchd (ppid 1)
  sh(root, `mkfifo ${root}/fifo; (tail -f ${root}/fifo 3<${root}/uv/.lock >/dev/null 2>&1 & )`);
  const env = `MAIPAI_DISK_ORG=${root}/org MAIPAI_SCRATCH_WEIGHTS=${root}/none MAIPAI_UV_CACHE=${root}/uv MAIPAI_ABANDONED_MIN_MB=0`;
  const script = join(import.meta.dir, "disk-keeper.sh");
  const ex = out(sh(root, `${env} bash ${script} experiments --older-days 14`));
  expect(ex).toMatch(/abandoned.*stale/);
  expect(ex).not.toMatch(/abandoned.*(finished|busy)/);
  const dev = out(sh(root, `${env} bash ${script} devservers`));
  sh(root, `pkill -f '${root}/fifo'`);
  expect(dev).toMatch(/orphaned.*tail -f/);
});

test("the archived-session job also sweeps, at most once per interval", () => {
  const f = ignoredFixture();
  const env = `${f.env} HOME=${f.root}/nohome MAIPAI_DISK_SWEEP_IDLE_SECS=0`;
  sh(f.home, `${env} bash ${f.script} worktrees --archived --apply`);
  expect(existsSync(f.t.done)).toBe(false);
  expect(existsSync(f.t.ahead)).toBe(true);
  const again = out(sh(f.home, `${env} bash ${f.script} worktrees --archived --apply`));
  expect(again).not.toContain("Scheduled sweep");
});
