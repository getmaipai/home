// The robot's Python must be able to load the robot code (agent/home_client.py and agent/home_report.py) before any accept test starts the robot.
export const STALE_VENV_MESSAGE = "The reachy venv is stale: run uv sync in reachy-mini/host.";

/** Imports the voice client and the agent's report module (the one that declares the robot to the shared package) with the robot's Python; throws the plain stale-venv message when that fails or takes longer than limitMs. */
export async function checkRobotVenv(python: string, pythonPath: string, limitMs = 10_000): Promise<void> {
  const proc = Bun.spawn([python, "-c", "import home_client, home_report"], { stdout: "ignore", stderr: "pipe", env: { ...process.env, PYTHONPATH: pythonPath } });
  const timer = setTimeout(() => proc.kill("SIGKILL"), limitMs);
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0) {
    const why = (await new Response(proc.stderr as ReadableStream).text()).trim().split("\n").pop() ?? "";
    throw new Error(`${STALE_VENV_MESSAGE}${why ? ` (${why})` : ""}`);
  }
}
