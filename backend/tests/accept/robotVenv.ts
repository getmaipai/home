// The robot's Python must be able to load the robot code (agent/home_client.py and agent/home_report.py) before any accept test starts the robot.
export const STALE_VENV_MESSAGE = "The reachy venv is stale: run uv sync in reachy-mini/host.";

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
