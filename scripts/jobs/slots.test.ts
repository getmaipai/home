// Suite slots (scripts/jobs/slots.ts): a counting limit for full test runs, `lease.sh run --slots suite:2 -- <cmd>`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LEASE = join(import.meta.dir, "lease.ts");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const mk = () => { const d = mkdtempSync(join(tmpdir(), "slots-")); temps.push(d); return d; };
const env = (state: string, extra: Record<string, string> = {}) => ({ PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_JOBS_DIR: state, MAIPAI_LEASE_POLL_MS: "50", ...extra });
const run = (e: Record<string, string>, extra: string[], cmd: string[]) =>
  Bun.spawn(["bun", LEASE, "run", ...extra, "--", ...cmd], { env: e, stdout: "pipe", stderr: "pipe" });
const text = async (p: ReturnType<typeof run>) => { const [o, er] = await Promise.all([new Response(p.stdout as ReadableStream).text(), new Response(p.stderr as ReadableStream).text()]); await p.exited; return { o, er, code: p.exitCode }; };

describe("suite slots", () => {
  test("3 runs, 2 slots: the third waits with a plain line until one finishes", async () => {
    const state = mk(); const e = env(state);
    const a = run(e, ["--slots", "suite:2", "--what", "run-a"], ["sleep", "1.5"]);
    const b = run(e, ["--slots", "suite:2", "--what", "run-b"], ["sleep", "1.5"]);
    await Bun.sleep(600);
    const t0 = Date.now();
    const c = run(e, ["--slots", "suite:2", "--what", "run-c"], ["true"]);
    const r = await text(c);
    expect(r.code).toBe(0);
    expect(Date.now() - t0).toBeGreaterThan(600); // it had to wait for a or b
    expect(r.er).toContain("Waiting for a test slot (2 of 2 in use by ");
    await Promise.all([a.exited, b.exited]);
  });
  test("a dead holder's slot is reclaimed", async () => {
    const state = mk(); const e = env(state);
    const dir = join(state, "slots", "suite"); mkdirSync(dir, { recursive: true });
    for (const n of ["x", "y"]) writeFileSync(join(dir, `${n}.json`), JSON.stringify({ id: n, pid: 2_000_000_000, what: n, since: 1 }));
    const r = await text(run(e, ["--slots", "suite:2"], ["echo", "ran"]));
    expect(r.code).toBe(0); expect(r.o).toContain("ran");
    expect(r.er).not.toContain("Waiting");
  });
  test("the wait times out with a plain line and the command never runs", async () => {
    const state = mk(); const e = env(state);
    const a = run(e, ["--slots", "suite:1"], ["sleep", "3"]);
    await Bun.sleep(600);
    const r = await text(run(e, ["--slots", "suite:1", "--wait", "1s"], ["echo", "should-not-run"]));
    expect(r.code).toBe(75);
    expect(r.o).not.toContain("should-not-run");
    expect(r.er).toContain("Gave up waiting for a test slot");
    a.kill(); await a.exited;
  });
  test("the slot is returned when the command fails, and its exit code passes through", async () => {
    const state = mk(); const e = env(state);
    expect((await text(run(e, ["--slots", "suite:1"], ["sh", "-c", "exit 7"]))).code).toBe(7);
    expect((await text(run(e, ["--slots", "suite:1", "--wait", "1s"], ["true"]))).code).toBe(0);
  });
});
