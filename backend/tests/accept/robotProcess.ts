// The robot side of an acceptance test: the real Home voice client (agent/home_client.py) as its own process, with the stand-in daemon, the
// microphone and speaker commands, and the robot library from agent/tests/accept/hw. The test sees only what the robot does: the head targets
// the robot library received, the sound the speaker was given, and the client's own lines.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botHostOverlay, checkRobotVenv, pinnedBotHostVersion } from "./robotVenv";
import { spawnRobotProc, killRobotProc } from "./robotGuard";

const MAIN = `${process.env.HOME}/Developer/github.com/getmaipai/reachy-mini`;
/** The robot code: REACHY_MINI_DIR when set (a checkout under test), else the landed code (origin/main of the standard checkout), read without touching that checkout. */
function robotCode(): string {
  if (process.env.REACHY_MINI_DIR) return process.env.REACHY_MINI_DIR;
  const dir = mkdtempSync(join(tmpdir(), "robot-code-"));
  const tar = Bun.spawnSync(["sh", "-c", `git -C ${MAIN} archive origin/main agent | tar -x -C ${dir}`]);
  if (tar.exitCode !== 0) throw new Error("could not read the robot code from origin/main of " + MAIN + ": " + tar.stderr.toString());
  return dir;
}
export const REACHY = robotCode();
/** The Python with the robot's dependencies installed: always the standard checkout's environment (or REACHY_PYTHON). */
/** The shared package version that code pins, read the same way as the code (the checkout under test, else origin/main). */
function pyprojectText(): string {
  return process.env.REACHY_MINI_DIR
    ? (existsSync(`${process.env.REACHY_MINI_DIR}/host/pyproject.toml`) ? readFileSync(`${process.env.REACHY_MINI_DIR}/host/pyproject.toml`, "utf8") : "")
    : Bun.spawnSync(["git", "-C", MAIN, "show", "origin/main:host/pyproject.toml"]).stdout.toString();
}
const PYTHON = process.env.REACHY_PYTHON ?? `${process.env.REACHY_MINI_DIR ?? MAIN}/host/.venv/bin/python`;

export interface Pose { t: number; call: string; head_yaw_deg: number; head_pitch_deg: number; body_yaw_rad: number }

export class RobotProcess {
  readonly dir = mkdtempSync(join(tmpdir(), "robot-"));
  readonly lines: string[] = [];
  private client!: ReturnType<typeof Bun.spawn>;
  private daemon!: ReturnType<typeof Bun.spawn>;
  private constructor(readonly micWav: string) {}

  static async start(opts: { homeUrl: string; deviceToken: string; mic: Uint8Array; doaAngle?: number; speechAtStart?: boolean; full?: boolean }): Promise<RobotProcess> {
    const robot = new RobotProcess("");
    const home = join(robot.dir, "home");
    mkdirSync(join(home, ".config", "maipai"), { recursive: true });
    writeFileSync(join(home, ".config", "maipai", "reachy-duplex-token"), opts.deviceToken, { mode: 0o600 });
    const micWav = join(robot.dir, "mic.wav");
    writeFileSync(micWav, opts.mic);
    for (const f of ["poses.jsonl", "queued.jsonl", "speaker.raw"]) writeFileSync(join(robot.dir, f), "");
    const accept = `${REACHY}/agent/tests/accept`;
    const pyproject = pyprojectText();
    const pythonPath = [botHostOverlay(PYTHON, pyproject), `${accept}/hw`, `${REACHY}/agent`].filter(Boolean).join(":");
    await checkRobotVenv(PYTHON, pythonPath, 10_000, pinnedBotHostVersion(pyproject));
    robot.daemon = spawnRobotProc([PYTHON, "-u", `${accept}/daemon_main.py`], { stdout: "pipe", stderr: "ignore", env: { ...process.env, PYTHONPATH: pythonPath, ACCEPT_DOA_ANGLE: String(opts.doaAngle ?? Math.PI / 2), ACCEPT_DOA_FILE: join(robot.dir, "doa.json"), ACCEPT_FACE_FILE: join(robot.dir, "face.json"), ACCEPT_POSE_LOG: join(robot.dir, "poses.jsonl"), ACCEPT_SPEECH_DETECTED: opts.speechAtStart ? "1" : "0" } });
    const reader = (robot.daemon.stdout as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    const api = new TextDecoder().decode(first.value).trim();
    const env = {
      ...process.env, HOME: home, PATH: `${accept}/hw/bin:${process.env.PATH}`, PYTHONPATH: pythonPath, PYTHONUNBUFFERED: "1",
      AGENT_HOME_URL: opts.homeUrl, AGENT_HOME_BODY: "1", AGENT_API: api, AGENT_REACHY_PYTHON: `${accept}/hw/bin/reachy-python`, ACCEPT_PYTHON: PYTHON, ACCEPT_HW: `${accept}/hw`, ACCEPT_AGENT: `${REACHY}/agent`,
      ACCEPT_MIC_WAV: micWav, ACCEPT_VIDEO_JPEG: join(robot.dir, "video.jpg"), ACCEPT_POSE_LOG: join(robot.dir, "poses.jsonl"), ACCEPT_QUEUE_LOG: join(robot.dir, "queued.jsonl"), ACCEPT_SPEAKER_RAW: join(robot.dir, "speaker.raw"),
    };
    // full: the whole MaiPai Agent (agent_service.py) runs, as on a robot; it starts the voice client itself and opens Home's command channel.
    const fullEnv = opts.full ? { AGENT_BRAIN_MODE: "home", AGENT_WAKE_WORD: "0", AGENT_SURVEY: "0", AGENT_AUTO_SLEEP_MIN: "0", AGENT_SOFT_WAKE: "0", AGENT_VOLUME: "70" } : {};
    robot.client = spawnRobotProc([PYTHON, "-u", `${REACHY}/agent/${opts.full ? "agent_service.py" : "home_client.py"}`], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...env, ...fullEnv } });
    for (const stream of [robot.client.stdout, robot.client.stderr] as ReadableStream<Uint8Array>[]) {
      void (async () => { const dec = new TextDecoder(); for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) robot.lines.push(...dec.decode(chunk).split("\n").filter(Boolean)); })();
    }
    return robot;
  }

  /** Move the sound to this bearing in the daemon's own convention (radians; pi/2 is straight ahead, smaller is to the left). */
  soundFrom(angle: number) { writeFileSync(join(this.dir, "doa.json"), JSON.stringify({ angle })); }
  /** A person stands at this bearing in the room (degrees, positive to the left), or nobody does. The stand-in daemon's face tracker reports them as the head moves. */
  faceAt(worldYawDeg: number | null) { writeFileSync(join(this.dir, "face.json"), JSON.stringify(worldYawDeg === null ? {} : { world_yaw_deg: worldYawDeg })); }
  /** What the camera shows from now on (the bytes of a picture); null shows nothing. */
  see(jpeg: Uint8Array | null) { if (jpeg) writeFileSync(join(this.dir, "video.jpg"), jpeg); else rmSync(join(this.dir, "video.jpg"), { force: true }); }
  wake() { (this.client.stdin as unknown as { write(s: string): void; flush(): void }).write("wake\n"); (this.client.stdin as unknown as { flush(): void }).flush(); }
  poses(): Pose[] {
    const file = join(this.dir, "poses.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Pose) : [];
  }
  speakerBytes(): number { return statSync(join(this.dir, "speaker.raw")).size; }
  /** The agent log of a full agent (its own file, not the client's output). */
  agentLog(): string { const f = join(this.dir, "home", "maipai-agent", "agent.log"); return existsSync(f) ? readFileSync(f, "utf8") : ""; }
  stop() { if (this.client) killRobotProc(this.client); if (this.daemon) killRobotProc(this.daemon); rmSync(this.dir, { recursive: true, force: true }); }
}
