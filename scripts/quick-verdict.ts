#!/usr/bin/env bun
// FAST-TIER-01 (PREP-57/58): the watcher's per-landing verdict. Runs only the tests a range of commits can affect (scripts/test-changed.sh),
// a short standing smoke list (scripts/gate/smoke.txt) and whatever was red last time; the full suite runs nightly (scripts/nightly.sh).
// Each file gets its own bun process, so one file cannot disturb another; the ledger's serial (load sensitive) files run one at a time after the rest.
// Output matches the full suite's ("== leg:" and "shard: failing files:"), so the watcher's parsing, reruns and bisect work unchanged.
// Usage: bun scripts/quick-verdict.ts --root <checkout> --base <sha> [--also "<file> <file>"]
import { existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

const WORKSPACES = ["scripts", "backend", "frontend"] as const;
type Workspace = (typeof WORKSPACES)[number];
type Ledger = { serial?: Record<string, { file: string }[]>; bench?: Record<string, { file: string }[]>; skipped?: { workspace: string; file: string }[] };

/** A change to these cannot change a test result: the commit inherits the verdict before it. */
export function isInert(path: string): boolean {
  return /^docs\//.test(path) || /\.md$/.test(path);
}

export function split(path: string): { ws: Workspace; file: string } | null {
  const slash = path.indexOf("/");
  const ws = path.slice(0, slash) as Workspace;
  return slash > 0 && WORKSPACES.includes(ws) ? { ws, file: path.slice(slash + 1) } : null;
}

/** The ledger's serial files last; its bench and skipped files never. */
export function plan(tests: string[], ledger: Ledger): { parallel: string[]; serial: string[] } {
  const parallel: string[] = [];
  const serial: string[] = [];
  for (const path of [...new Set(tests)].sort()) {
    const at = split(path);
    if (!at) continue;
    const listed = (entries?: { file: string }[]) => (entries ?? []).some((entry) => entry.file === at.file);
    if (listed(ledger.bench?.[at.ws]) || (ledger.skipped ?? []).some((entry) => entry.workspace === at.ws && entry.file === at.file)) continue;
    (listed(ledger.serial?.[at.ws]) ? serial : parallel).push(path);
  }
  return { parallel, serial };
}

function lines(command: string[], cwd: string): string[] {
  const run = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`${command.join(" ")} failed: ${run.stderr.toString().trim()}`);
  return run.stdout.toString().split("\n").map((line) => line.trim()).filter(Boolean);
}

async function runFile(root: string, path: string, timeoutMs: number): Promise<{ path: string; ok: boolean; seconds: number; output: string }> {
  const { ws, file } = split(path)!;
  const began = Date.now();
  const cwd = ws === "scripts" ? join(root, "scripts") : join(root, ws);
  const proc = Bun.spawn([process.execPath, "test", "--timeout", "20000", `./${file}`], { cwd, stdout: "pipe", stderr: "pipe", env: process.env });
  const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(timer);
  return { path, ok: code === 0, seconds: (Date.now() - began) / 1000, output: out + err };
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] ?? "") : ""; };
  const root = resolve(option("--root") || join(import.meta.dir, ".."));
  const base = option("--base");
  const also = option("--also").split(/\s+/).filter(Boolean);
  const budget = Number(process.env.MAIPAI_QUICK_BUDGET_SECONDS ?? 300);
  const fileCap = Number(process.env.MAIPAI_QUICK_FILE_SECONDS ?? 1200) * 1000;
  const workers = Number(process.env.MAIPAI_QUICK_WORKERS ?? Math.max(2, Math.floor(cpus().length / 4)));
  const began = Date.now();

  const changed = lines(["git", "diff", "--name-only", base || "HEAD~1", "HEAD"], root);
  const code = changed.filter((path) => !isInert(path));
  if (code.length === 0 && also.length === 0) {
    console.log(`quick: ${changed.length} changed files, none of them code; the verdict before this stands`);
    return 0;
  }
  const impact = code.length ? lines(["bash", join(root, "scripts/test-changed.sh"), "--list", ...code], root).filter((path) => split(path)) : [];
  const smokePath = join(root, "scripts/gate/smoke.txt");
  const smoke = existsSync(smokePath) ? readFileSync(smokePath, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  const ledgerPath = join(root, "scripts/gate/flakes.json");
  const ledger: Ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : {};
  // A file deleted by the change is not run; a smoke or red-last-time file that no longer exists is not run either.
  const { parallel, serial } = plan([...impact, ...smoke, ...also].filter((path) => existsSync(join(root, path))), ledger);
  console.log(`quick: ${code.length} changed code files, ${parallel.length + serial.length} test files (${serial.length} one at a time)`);

  const results: Awaited<ReturnType<typeof runFile>>[] = [];
  const queue = [...parallel];
  await Promise.all(Array.from({ length: Math.max(1, workers) }, async () => {
    for (let path = queue.shift(); path; path = queue.shift()) results.push(await runFile(root, path, fileCap));
  }));
  for (const path of serial) results.push(await runFile(root, path, fileCap));

  const seconds = Math.round((Date.now() - began) / 1000);
  let failed = 0;
  for (const ws of WORKSPACES) {
    const inWs = results.filter((result) => split(result.path)!.ws === ws);
    if (inWs.length === 0) continue;
    const red = inWs.filter((result) => !result.ok);
    console.log(`== leg: ${ws} (exit ${red.length ? 1 : 0}, ${Math.round(inWs.reduce((sum, r) => sum + r.seconds, 0))} s)`);
    for (const result of red) console.log(result.output.split("\n").slice(-80).join("\n"));
    if (red.length) console.log(`shard: failing files: ${red.map((r) => split(r.path)!.file).join(" ")}`);
    failed += red.length;
  }
  if (seconds > budget) {
    const slowest = [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 3).map((r) => `${r.path} ${Math.round(r.seconds)} s`);
    console.log(`quick: OVER BUDGET, ${seconds} s of ${budget} s. Slowest: ${slowest.join(", ")}`);
  }
  console.log(`quick: ${failed ? "FAIL" : "PASS"} ${results.length} test files in ${seconds} s`);
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
