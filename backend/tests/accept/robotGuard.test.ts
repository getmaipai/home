// Regression: an accept run must not leave robot processes (agent_service.py, daemon_main.py and what they start) behind, whether it
// ends normally, exits early or is killed by a timeout.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnRobotProc, killRobotProc } from "./robotGuard";

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end && !f()) await Bun.sleep(100); return f(); };
// A fake robot: a shell that starts a grandchild (like agent_service.py starting home_client.py) and records both pids.
const fake = (file: string) => ["sh", "-c", `sleep 300 & echo "$$ $!" > ${file}; wait`];
const pids = async (file: string) => { await until(() => existsSync(file) && readFileSync(file, "utf8").includes(" ")); return readFileSync(file, "utf8").trim().split(" ").map(Number); };

test("stop kills the robot and what it started", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "rg-")), "pids");
  const p = spawnRobotProc(fake(f), { stdout: "ignore", stderr: "ignore" });
  const [a, b] = (await pids(f)) as [number, number];
  expect(alive(a) && alive(b)).toBe(true);
  killRobotProc(p);
  expect(await until(() => !alive(a) && !alive(b))).toBe(true);
});

for (const ending of ["exit", "sigkill"] as const) {
  test(`the robot dies when the test process ends by ${ending}`, async () => {
    const f = join(mkdtempSync(join(tmpdir(), "rg-")), "pids");
    const script = `import { spawnRobotProc } from ${JSON.stringify(join(import.meta.dir, "robotGuard"))};
spawnRobotProc(${JSON.stringify(fake(f))}, { stdout: "ignore", stderr: "ignore" });
await Bun.sleep(1500);
${ending === "exit" ? "process.exit(0);" : "process.kill(process.pid, 'SIGKILL');"}`;
    const host = Bun.spawn(["bun", "-e", script], { stdout: "ignore", stderr: "ignore" });
    const [a, b] = (await pids(f)) as [number, number];
    await host.exited;
    expect(await until(() => !alive(a) && !alive(b), 15000)).toBe(true);
  }, 30000);
}
