// The robot's Python must be able to load the robot code (agent/home_client.py and agent/home_report.py) before any accept test starts the robot.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const STALE_VENV_MESSAGE = "The reachy venv is stale: run uv sync in reachy-mini/host.";

type Install = (python: string, spec: string, into: string) => void;
const uvInstall: Install = (python, spec, into) => {
  const done = Bun.spawnSync(["uv", "pip", "install", "--no-deps", "--python", python, "--target", into, spec], { stdout: "ignore", stderr: "pipe", timeout: 180_000 });
  if (done.exitCode !== 0) throw new Error(`${STALE_VENV_MESSAGE} (could not fetch the pinned shared package: ${done.stderr.toString().trim().split("\n").pop() ?? ""})`);
};

/** The robot code under test is origin/main, which can pin a newer shared package than the checkout's environment holds. Then the pinned one is installed once into its own folder and returned, to go first on PYTHONPATH; the checkout is not touched. "" when nothing is needed. */
export function botHostOverlay(python: string, pyproject: string, cacheDir = join(homedir(), ".cache", "maipai", "accept-bot-host"), install: Install = uvInstall): string {
  const spec = /"(maipai-bot-host @ [^"]*@([0-9a-f]{40})#[^"]*)"/.exec(pyproject);
  const want = pinnedBotHostVersion(pyproject);
  if (!spec || !want) return "";
  const have = Bun.spawnSync([python, "-c", "import importlib.metadata as m; print(m.version('maipai-bot-host'))"], { stdout: "pipe", stderr: "ignore", timeout: 10_000 }).stdout.toString().trim();
  if (!have || have === want) return "";
  const into = join(cacheDir, spec[2]!);
  if (existsSync(into)) return into;
  mkdirSync(cacheDir, { recursive: true });
  const part = mkdtempSync(join(cacheDir, "part-"));
  try {
    install(python, spec[1]!, part);
    try { renameSync(part, into); } catch (error) { if (!existsSync(into)) throw error; } // another run got there first
  } finally {
    rmSync(part, { recursive: true, force: true });
  }
  return into;
}

/** Imports the voice client and the agent's report module (the one that declares the robot to the shared package) with the robot's Python; throws the plain stale-venv message when that fails, takes longer than limitMs, or (with wantBotHost) the installed shared package is another version than the robot code pins. */
export async function checkRobotVenv(python: string, pythonPath: string, limitMs = 10_000, wantBotHost?: string): Promise<void> {
  const proc = Bun.spawn([python, "-c", "import home_client, home_report"], { stdout: "ignore", stderr: "pipe", env: { ...process.env, PYTHONPATH: pythonPath } });
  const timer = setTimeout(() => proc.kill("SIGKILL"), limitMs);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0) {
    const why = (await new Response(proc.stderr as ReadableStream).text()).trim().split("\n").pop() ?? "";
    throw new Error(`${STALE_VENV_MESSAGE}${why ? ` (${why})` : ""}`);
  }
  if (!wantBotHost) return;
  // The import can succeed against an older shared package and fail later in ways that look like product bugs (a constructor argument the old package lacks), so compare versions here.
  const ver = Bun.spawnSync([python, "-c", "import importlib.metadata as m; print(m.version('maipai-bot-host'))"], { stdout: "pipe", stderr: "ignore", env: { ...process.env, PYTHONPATH: pythonPath }, timeout: limitMs });
  const have = ver.stdout.toString().trim();
  if (have && have !== wantBotHost) throw new Error(`${STALE_VENV_MESSAGE} (installed maipai-bot-host ${have}, the robot code pins ${wantBotHost})`);
}

/** The shared package version the robot code pins: the tag named in the comment beside the pin in host/pyproject.toml ("bot-host-v0.133.0" gives "0.133.0"). */
export function pinnedBotHostVersion(pyproject: string): string | undefined {
  return /maipai-bot-host @ .*bot-host-v(\d+\.\d+\.\d+)/.exec(pyproject)?.[1];
}
