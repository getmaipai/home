// Robot processes of an acceptance run: each starts as its own process group so the whole tree (agent_service.py and the voice client it
// starts) can be killed together, and is killed when the test process ends by any route: stop(), exit, a signal, or a hard kill (a
// timeout), where a small watcher outside the process notices the parent is gone.
type Opts = Parameters<typeof Bun.spawn>[1];
const live = new Set<number>();
let hooked = false;

function killGroup(pid: number) {
  try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
  live.delete(pid);
}
function hook() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => { for (const pid of [...live]) killGroup(pid); });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { for (const pid of [...live]) killGroup(pid); process.exit(1); });
}

export function spawnRobotProc(argv: string[], opts: Opts = {}) {
  hook();
  const proc = Bun.spawn(argv, { ...opts, detached: true } as NonNullable<Opts>);
  live.add(proc.pid);
  // Survives a SIGKILL of this process: waits for the parent to disappear, then kills the robot's group.
  Bun.spawn(["sh", "-c", `while kill -0 ${process.pid} 2>/dev/null && kill -0 ${proc.pid} 2>/dev/null; do sleep 1; done; kill -KILL -- -${proc.pid} 2>/dev/null`], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true }).unref();
  return proc;
}
export function killRobotProc(proc: { pid: number }) { killGroup(proc.pid); }
