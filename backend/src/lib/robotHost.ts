// ROBOT-HOST-01 part B: Home runs each hosted StackChan's Bot app as its own sidecar.
// The data directory is <data dir>/robots/<deviceId>/ with host.json (0600): ports leased once and kept forever,
// plus a single-use pairing secret (only its sha256 is stored) that lets the Bot app pair without a code.
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { createServer, createConnection, type Server } from "node:net";
import { readFileSync, writeFileSync, readdirSync, existsSync, rmSync, chmodSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path";
import { dataDir } from "@/lib/paths";
import { createHostedRobot, deleteDevice, getDeviceById, listDevicesByKind, grantedCapabilitiesOf } from "@/lib/devices";
import { deviceHasToken } from "@/lib/deviceTokens";
import { ensureBotRelease } from "@/lib/botRelease";
import { getSidecar, getSidecarCommand, registerSidecar, startSidecar, stopSidecar, unregisterSidecar } from "@/lib/sidecars";
import { robotsEnabled } from "@/lib/robots";
import { homePort } from "@/lib/ports";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { noteRobotProgramExit } from "@/lib/robotStatusHistory";
import type { StatusApp } from "@/lib/statusApps";
import { makeDir } from "@/lib/classFolders";
import { ROBOT_CAPABILITY_ROLES, ROBOT_PORT_MIN, ROBOT_PORT_MAX } from "@maipai/spec/records/robot.js";

export type HostPorts = Record<string, number>;
/** The program's encrypted link ports (voice, avatar and camera, photo upload). The program defaults them to 18775, 18776 and 8777, so a
 * second hosted robot could not bind them; each robot leases its own three and gets them in its environment. */
export type LinkPorts = { voice: number; avatar: number; http: number };
export type HostRecord = { deviceId: string; label: string; personId: string; ports: HostPorts; linkPorts?: LinkPorts; serve?: "gateway" | "translating"; secretHash?: string; enrollCodeId?: string;
  /** Developer tools for this one robot (an admin switch, off unless set). While on, the robot program is started with
   * MAIPAI_DEV_UNIT_TOOLS=1, which opens its lab tool routes to this computer only. Any hosted bot reads the same variable. */
  devTools?: boolean; createdAt: string };

const roots = join(dataDir, "robots");
const configs = new Map<string, HostRecord>();
const sidecarId = (deviceId: string): string => `robot-host:${deviceId}`;
const sha256 = (value: string): Buffer => createHash("sha256").update(value).digest();
const specDir = dirname(require.resolve("@maipai/spec/package.json"));

let releaseForTests: (() => Promise<{ dir: string }>) | null = null;
/** Test-only: replaces the Bot app release lookup with a stand-in directory. */
export function __setRobotHostReleaseForTests(fn: (() => Promise<{ dir: string }>) | null): void { releaseForTests = fn; }
/** The installed Bot app release every host launch and provision command runs from. */
export function robotHostRelease(): Promise<{ dir: string }> { return (releaseForTests ?? ensureBotRelease)(); }
/** The running process was launched from this exact release path; stopped hosts have no running version. */
export function robotHostRunningVersion(deviceId: string): string | null {
  const id = sidecarId(deviceId);
  if (getSidecar(id)?.status !== "running") return null;
  const executable = getSidecarCommand(id)?.[0];
  const match = executable?.match(/[\\/]releases[\\/]([^/\\]+?)-(?:darwin|linux|win32)-[^/\\]+[\\/]bot[\\/]bin[\\/]maipai-bot-host$/);
  return match?.[1] ?? null;
}
/** Test-only: forgets the in-memory host map, as a fresh process would. */
export function __resetRobotHostsForTests(): void { configs.clear(); for (const [port, server] of leases) { leases.delete(port); server.close(); } }

function validId(id: string): boolean { return /^device-[a-z0-9]+$/.test(id); }
function hostPath(id: string): string {
  if (!validId(id)) throw new Error("That is not a robot device id.");
  return join(roots, id, "host.json");
}
function readHost(id: string): HostRecord | null {
  try { return JSON.parse(readFileSync(hostPath(id), "utf8")) as HostRecord; } catch { return null; }
}
export function getRobotHostRecord(id: string): HostRecord | null { return readHost(id); }
export function updateRobotHostRecord(id: string, update: Partial<Pick<HostRecord, "enrollCodeId">>): HostRecord {
  const host = readHost(id);
  if (!host) throw new Error("This robot host could not be found. Try again or remove the robot.");
  Object.assign(host, update);
  writeHost(host);
  configs.set(id, host);
  return host;
}
let restartForTests: ((deviceId: string) => Promise<void>) | null = null;
export function __setRobotHostRestartForTests(fn: ((deviceId: string) => Promise<void>) | null): void { restartForTests = fn; }
/** Stop and start one hosted robot's program, so it picks up a changed start environment. A program that is not registered
 * (Robots off, or the release not downloaded yet) is left alone: its next start reads the record anyway. */
async function restartRobotHost(deviceId: string): Promise<void> {
  if (restartForTests) return restartForTests(deviceId);
  const id = sidecarId(deviceId);
  if (!getSidecar(id)) return;
  await stopSidecar(id);
  await startSidecar(id);
}
/** Turn developer tools on or off for one hosted robot. Returns whether its program was restarted (only when the value changed). */
export async function setRobotHostDevTools(deviceId: string, enabled: boolean): Promise<{ enabled: boolean; restarted: boolean }> {
  const host = readHost(deviceId);
  if (!host) throw new Error("This robot host could not be found. Try again or remove the robot.");
  if ((host.devTools === true) === enabled) return { enabled, restarted: false };
  host.devTools = enabled;
  writeHost(host);
  configs.set(deviceId, host);
  await restartRobotHost(deviceId);
  return { enabled, restarted: true };
}
/** The unit has connected, so its single-use enrollment code is spent: the install is no longer pending. Returns whether anything changed. */
export function settleRobotEnrollment(id: string): boolean {
  const host = readHost(id);
  if (!host?.enrollCodeId) return false;
  delete host.enrollCodeId;
  writeHost(host);
  configs.set(id, host);
  return true;
}
export function robotHostDataDir(id: string): string { return join(roots, id); }
function writeHost(host: HostRecord): void {
  const file = hostPath(host.deviceId);
  makeDir(join(roots, host.deviceId), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, JSON.stringify(host, null, 2), { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}
function writeSecret(host: HostRecord): void {
  const secret = randomBytes(32).toString("hex");
  const current = readHost(host.deviceId) ?? host;
  current.secretHash = sha256(secret).toString("hex");
  host.secretHash = current.secretHash;
  writeHost(current);
  const file = join(roots, host.deviceId, "pairing-secret");
  writeFileSync(file, secret, { mode: 0o600 });
  chmodSync(file, 0o600);
}
const leases = new Map<number, Server>();
async function choosePort(exclude: ReadonlySet<number> = new Set()): Promise<number> {
  for (let port = ROBOT_PORT_MIN; port <= ROBOT_PORT_MAX; port++) {
    if (exclude.has(port) || leases.has(port)) continue;
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "0.0.0.0", resolve); });
      leases.set(port, server);
      return port;
    } catch { server.close(); }
  }
  throw new Error(`No robot port is available in ${ROBOT_PORT_MIN}-${ROBOT_PORT_MAX}.`);
}
async function releasePort(port: number): Promise<void> {
  const server = leases.get(port);
  if (!server) return;
  leases.delete(port);
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
async function holdHostPorts(host: HostRecord): Promise<void> {
  for (const port of Object.values(host.ports)) await releasePort(port);
  // A listener on another address (a stranger on 127.0.0.1) does not stop a 0.0.0.0 trial bind on every platform,
  // so look for a live listener first, as before; our own old child gets a moment to let go.
  await waitForOwnPortsToClear(host, 3000);
  const taken = await firstPortInUse(host);
  if (taken !== null) throw new Error(`port-in-use:${taken}`);
  for (const port of Object.values(host.ports)) {
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "0.0.0.0", resolve); });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    } catch {
      server.close();
      throw new Error(`port-in-use:${port}`);
    }
  }
}
function rolesFor(deviceId: string, serve: "gateway" | "translating"): string[] {
  // Granted only (plan F5): a role starts a model and opens a port, so a body's own report never adds one.
  const roles = new Set(grantedCapabilitiesOf(deviceId).flatMap((capability) => (ROBOT_CAPABILITY_ROLES as Record<string, readonly string[]>)[capability] ?? []));
  if (serve === "translating") for (const role of ["voice", "avatar", "vision"]) roles.add(role);
  if (serve === "gateway") roles.add("control");
  return [...roles].sort();
}
function tcpConnects(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, 1500);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.once("error", () => { clearTimeout(timer); resolve(false); });
  });
}
function statusApp(host: HostRecord): StatusApp {
  return { id: sidecarId(host.deviceId), name: `Robot brain for ${host.label}`, needs: [{ kind: "engine", id: sidecarId(host.deviceId), name: "Robot brain", purpose: `Run ${host.label}`, required: true }] };
}

async function raisePortIssue(host: HostRecord, port: number | null): Promise<void> {
  const which = port === null ? "One of its ports is" : `Port ${port} is`;
  await raiseIssue({
    source: sidecarId(host.deviceId), key: "port-in-use", severity: "error",
    title: `Robot brain for ${host.label} can't start`,
    detail: `${which} in use by another program. Close that program or restart the computer, then try again.`,
    fix: { label: "Try again", action: `restart_sidecar:${sidecarId(host.deviceId)}` },
  });
}
/** A stopped host's process may take a moment to release its ports; waits for that, never kills anything. */
async function waitForOwnPortsToClear(host: HostRecord, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && (await firstPortInUse(host)) !== null) await new Promise((r) => setTimeout(r, 100));
}
async function firstPortInUse(host: HostRecord): Promise<number | null> {
  for (const port of Object.values(host.ports)) if (await tcpConnects(port)) return port;
  return null;
}

/** Every port any known host holds, its brain ports and its link ports, so a new lease never repeats one. */
function takenPorts(): Set<number> {
  return new Set([...configs.values()].flatMap((h) => [...Object.values(h.ports), ...(h.linkPorts ? Object.values(h.linkPorts) : [])]));
}
/** Leases the three link ports once and keeps them in host.json; a host that has them keeps them. */
export async function ensureLinkPorts(host: HostRecord): Promise<LinkPorts> {
  if (host.linkPorts) return host.linkPorts;
  configs.set(host.deviceId, host);
  const reserved = takenPorts();
  const lease = async (): Promise<number> => { const port = await choosePort(reserved); reserved.add(port); await releasePort(port); return port; };
  host.linkPorts = { voice: await lease(), avatar: await lease(), http: await lease() };
  writeHost(host);
  return host.linkPorts;
}
/** The program reads these to open its encrypted listeners on this robot's own ports. The alias asks it to also serve the avatar on 8766,
 * the port unit firmware 0.3.1 dials whatever the voice port is (the program skips it when another robot already holds it). */
export function linkEnvironment(host: HostRecord): Record<string, string> {
  return { ...linkPortEnvironment(host), ...(host.devTools === true ? { MAIPAI_DEV_UNIT_TOOLS: "1" } : {}) };
}
function linkPortEnvironment(host: HostRecord): Record<string, string> {
  const ports = host.linkPorts;
  return ports ? { MAIPAI_LINK_VOICE_PORT: String(ports.voice), MAIPAI_LINK_AVATAR_PORT: String(ports.avatar), MAIPAI_LINK_HTTP_PORT: String(ports.http), MAIPAI_STACKCHAN_AVATAR_ALIAS_PORT: "8766" } : {};
}

async function migratePorts(host: HostRecord): Promise<void> {
  let changed = false;
  for (const [role, port] of Object.entries(host.ports)) {
    if (port >= ROBOT_PORT_MIN && port <= ROBOT_PORT_MAX) continue;
    const replacement = await choosePort(new Set(Object.values(host.ports)));
    await releasePort(port);
    host.ports[role] = replacement;
    changed = true;
  }
  if (changed) writeHost(host);
}

const pidFile = (deviceId: string): string => join(roots, deviceId, "host.pid");
function commandOf(pid: number): string {
  try { return Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]).stdout.toString(); } catch { return ""; }
}
/** True when the command line is a Bot app of ours. The shipped launcher (`maipai-bot-host`, then `python3 -m maipai_body.hub_host`)
 * ends in `os.execv(python3 -m maipai_body.app)`, so a running Bot app shows neither the launcher name nor the data directory (they
 * live in its environment). It is ours when it names the Bot app module and either this host's data directory or a Bot app release
 * under this Home's robots/releases folder. */
function isOurBotApp(command: string, host: HostRecord): boolean {
  const module = command.includes("maipai-bot-host") || command.includes("maipai_body.hub_host") || command.includes("maipai_body.app");
  return module && (command.includes(join(roots, host.deviceId)) || command.includes(join(roots, "releases") + "/"));
}
/** Pids listening on a TCP port (read-only lookup; nothing is signalled here). */
function listenersOn(port: number): number[] {
  try {
    const out = Bun.spawnSync(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).stdout.toString();
    return out.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 1);
  } catch { return []; }
}
function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
async function stopPid(pid: number): Promise<void> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    try { process.kill(pid, signal); } catch { return; }
    const end = Date.now() + 4000;
    while (Date.now() < end) { if (!alive(pid)) return; await new Promise((r) => setTimeout(r, 100)); }
  }
}
/** A Bot app left over from a previous Home run is stopped. Candidates are the recorded pid and whatever listens on this host's
 * own ports (ports are leased per host, so a holder of one is this host's brain or a stranger); each is stopped only when its
 * command line is our Bot app (isOurBotApp). Anything else is left strictly alone. */
async function reapStaleBotApp(host: HostRecord): Promise<void> {
  let recorded = NaN;
  try { recorded = Number(readFileSync(pidFile(host.deviceId), "utf8").trim()); } catch { /* none recorded */ }
  const candidates = new Set<number>();
  if (Number.isInteger(recorded) && recorded > 1) candidates.add(recorded);
  for (const port of Object.values(host.ports)) for (const pid of listenersOn(port)) candidates.add(pid);
  for (const pid of candidates) {
    if (pid === process.pid || !alive(pid)) continue;
    if (isOurBotApp(commandOf(pid), host)) await stopPid(pid);
  }
  if (!Number.isInteger(recorded) || !alive(recorded)) rmSync(pidFile(host.deviceId), { force: true });
}

// ROBOT-HOST-SURVIVE-01: the program outlives a Home restart, and the next Home adopts it when nothing about its start changed.
const startFile = (deviceId: string): string => join(roots, deviceId, "host.start");
/** What a start of this host would be, as one hash: the command line (it names the release or the gateway, the ports and the
 * data directory), the executable's identity on disk (a reinstall changes it) and the environment Home adds. Only the hash is
 * stored, never the values. */
function startFingerprint(command: readonly string[], env: Record<string, string>): string {
  let file = "";
  try { const s = statSync(command[0]!); file = `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { /* a missing executable never matches a stored start */ }
  return sha256(JSON.stringify([command, file, Object.entries(env).sort(([a], [b]) => a.localeCompare(b))])).toString("hex");
}
/** The pid of this host's program when it is still running exactly as Home would start it now, else null. All of: the
 * recorded pid is alive, its command line is our Bot app, that same pid listens on the host's own port, the stored start
 * equals today's, and it answers. Anything less and the caller stops it and starts a new one (reapStaleBotApp). */
async function adoptable(host: HostRecord, command: readonly string[], env: Record<string, string>): Promise<number | null> {
  let pid = NaN; let stored = "";
  try { pid = Number(readFileSync(pidFile(host.deviceId), "utf8").trim()); stored = readFileSync(startFile(host.deviceId), "utf8").trim(); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !alive(pid)) return null;
  if (!isOurBotApp(commandOf(pid), host)) return null;
  const port = host.ports.voice ?? Object.values(host.ports)[0]!;
  if (!listenersOn(port).includes(pid)) return null;
  if (stored !== startFingerprint(command, env)) return null;
  return (await tcpConnects(port)) ? pid : null;
}
/** Boot with Robots off, or a host whose device is gone: a program left running by the last Home is stopped. */
async function stopLeftover(host: HostRecord): Promise<void> {
  await reapStaleBotApp(host);
  rmSync(pidFile(host.deviceId), { force: true });
  rmSync(startFile(host.deviceId), { force: true });
}

/** MAIPAI_GATEWAY_PAIRING_PORTS for the gateway process: the control port while the robot has no device token, else nothing. */
export function gatewayEnvironment(host: HostRecord): Record<string, string> {
  const control = host.ports.control;
  return control && !deviceHasToken(host.deviceId) ? { MAIPAI_GATEWAY_PAIRING_PORTS: String(control) } : {};
}

function register(host: HostRecord, releaseDir: string): void {
  configs.set(host.deviceId, host);
  const id = sidecarId(host.deviceId);
  // Registering again would drop the entry that tracks a running process, so an existing declaration is reused.
  if (getSidecar(id)) return;
  const gateway = host.serve === "gateway";
  const roles = rolesFor(host.deviceId, gateway ? "gateway" : "translating");
  const portArgs = gateway
    ? ["--gateway", "--device-id", host.deviceId, "--roles", roles.join(","), "--ports", Object.entries(host.ports).map(([role, port]) => `${role}:${port}`).join(","), "--spec-dir", specDir, "--home-port", String(homePort())]
    : ["--data-dir", join(roots, host.deviceId), "--hub-url", `http://127.0.0.1:${homePort()}`, "--voice-port", String(host.ports.voice), "--avatar-port", String(host.ports.avatar), "--vision-port", String(host.ports.vision), "--label", host.label];
  const executable = gateway ? process.env.MAIPAI_BOT_HOST_COMMAND : join(releaseDir, "bot/bin/maipai-bot-host");
  if (gateway && !executable) throw new Error("The robot gateway command is not configured. Set MAIPAI_BOT_HOST_COMMAND to the installed maipai-bot-host executable.");
  const command = [executable ?? join(releaseDir, "bot/bin/maipai-bot-host"), "run", ...portArgs];
  // The record is read again at each start, so a switch changed since registration (developer tools) takes effect on restart,
  // and changes the start fingerprint, so a program started without it is not adopted.
  const startEnv = (): Record<string, string> => (gateway ? gatewayEnvironment(host) : linkEnvironment(configs.get(host.deviceId) ?? host));
  registerSidecar({
    id,
    label: `Robot brain for ${host.label}`,
    backupMode: "include",
    command,
    survivesHubRestart: true,
    adopt: () => adoptable(host, command, startEnv()),
    // The registered environment is read when the process starts, and beforeStart (below) has leased the link ports by then.
    // A gateway robot with no device token yet gets its control port named, so the gateway opens the one-time-code pairing
    // window for it (and only it); once the robot is paired the next start leaves it out and the window stays shut.
    env: startEnv,
    // Healthy means the voice port accepts a connection. No port is given to the sidecar: it never frees a port by killing its holder.
    healthCheck: () => tcpConnects(host.ports.voice ?? Object.values(host.ports)[0]!),
    // Robots off refuses every start, the timer restart and the Repairs Restart button included.
    canStart: () => robotsEnabled() && !!getDeviceById(host.deviceId),
    // Every start (first, crash restart, Try again): stop a leftover Bot app of ours, make sure the ports are free, and give an
    // unpaired robot a fresh single-use secret.
    beforeStart: async () => {
      await migratePorts(host);
      if (!gateway) await ensureLinkPorts(host);
      await reapStaleBotApp(host);
      // Home leases are released, then each port is trial-bound and immediately released
      // so the child can claim it. Never retain a lease while the child runs.
      await holdHostPorts(host);
      // A Forget while this start waited must not recreate the robot's directory.
      if (!configs.has(host.deviceId)) throw new Error("robot host forgotten");
      if (host.serve !== "gateway" && !deviceHasToken(host.deviceId)) writeSecret(host);
    },
    // The pid and the start's fingerprint are what the next Home needs to adopt this process; without them it starts a new one.
    onSpawn: (pid) => {
      try { writeFileSync(pidFile(host.deviceId), String(pid), { mode: 0o600 }); writeFileSync(startFile(host.deviceId), startFingerprint(command, startEnv()), { mode: 0o600 }); }
      catch { /* without the files the next boot stops and starts the program, as before */ }
    },
    // "port-in-use:N" (found before start) and exit 75 (the Bot app's own code) are one Repairs item, not a crash item.
    onFailure: async (reason) => {
      const named = /port-in-use:(\d+)/.exec(reason);
      if (!named && !/\bcode 75\b/.test(reason)) return false;
      await raisePortIssue(host, named ? Number(named[1]) : await firstPortInUse(host));
      return true;
    },
    onHealthy: () => resolveIssue(sidecarId(host.deviceId), "port-in-use"),
    // ROBOT-EXIT-REASON-01: every exit of the program is an offline row in the robot's history that says why.
    onDown: (down) => noteRobotProgramExit(host.deviceId, down.cause === "exit_code" ? `exit_code:${down.code}` : down.cause === "signal" ? `signal:${down.signal}` : down.cause === "stopped" ? down.why : down.cause),
  });
}

const inFlight = new Map<string, Promise<void>>();
function setup(host: HostRecord): Promise<void> {
  const running = inFlight.get(host.deviceId);
  if (running) return running;
  const work = setupOnce(host).finally(() => inFlight.delete(host.deviceId));
  inFlight.set(host.deviceId, work);
  return work;
}
async function setupOnce(host: HostRecord): Promise<void> {
  if (!robotsEnabled()) return;
  const id = sidecarId(host.deviceId);
  const state = getSidecar(id)?.status;
  if (state === "running" || state === "starting") return;
  const release = host.serve === "gateway" ? { dir: "" } : await robotHostRelease();
  // The release download can take a while; Robots may have been turned off (or the robot forgotten) meanwhile.
  if (!robotsEnabled() || !getDeviceById(host.deviceId) || !configs.has(host.deviceId)) return;
  register(host, release.dir);
  // Keep reserved ports for other hosts, but the ports for this process are
  // released by beforeStart before its trial bind and child spawn.
  await startSidecar(id);
}

function mintHostedRobotSecret(host: HostRecord): string {
  const secret = randomBytes(32).toString("hex");
  host.secretHash = sha256(secret).toString("hex");
  writeHost(host);
  configs.set(host.deviceId, host);
  return secret;
}
export function replaceHostedRobotSecret(deviceId: string): string | null {
  const host = readHost(deviceId);
  if (!host || host.serve !== "gateway" || deviceHasToken(deviceId)) return null;
  return mintHostedRobotSecret(host);
}

export async function createRobotHost({ label, personId, serve = "translating", capabilities }: { label: string; personId: string; serve?: "gateway" | "translating"; capabilities?: string[] }): Promise<{ deviceId: string; ports: HostPorts; enrollmentCode?: string }> {
  if (!robotsEnabled()) throw new Error("Robots are turned off on this home.");
  const cleanLabel = label.trim().slice(0, 60) || "StackChan";
  if (serve === "translating") await robotHostRelease();
  const device = createHostedRobot(cleanLabel, personId, capabilities ?? (serve === "translating" ? ["no_vendor_login", "mic", "speaker", "screen", "camera"] : ["no_vendor_login"]));
  try {
    // Every known host's ports stay off the table even while its child (not Home) holds them.
    const reserved = takenPorts();
    const roles = rolesFor(device.id, serve);
    const ports: HostPorts = {};
    for (const role of roles) { const port = await choosePort(reserved); reserved.add(port); ports[role] = port; }
    const host: HostRecord = { deviceId: device.id, label: device.name, personId, ports, serve, createdAt: new Date().toISOString() };
    const enrollmentCode = serve === "gateway" ? mintHostedRobotSecret(host) : undefined;
    writeHost(host);
    configs.set(host.deviceId, host);
    await setup(host);
    return { deviceId: device.id, ports, ...(enrollmentCode ? { enrollmentCode } : {}) };
  } catch (error) {
    const allocated = configs.get(device.id)?.ports ?? {};
    for (const port of Object.values(allocated)) await releasePort(port);
    if (configs.has(device.id) || existsSync(join(roots, device.id))) await forgetRobotHost(device.id);
    deleteDevice(device.id, personId);
    throw error;
  }
}

/** Boot and Robots-on: starts every host whose device still exists. Never throws; one bad host does not stop the rest. */
export async function startRobotHosts(): Promise<void> {
  if (!existsSync(roots)) return;
  const on = robotsEnabled();
  for (const entry of readdirSync(roots, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId(entry.name)) continue;
    const host = readHost(entry.name);
    if (!host) continue;
    // The last Home may have left this program running for us (ROBOT-HOST-SURVIVE-01); nobody wants it now.
    if (!on || !getDeviceById(host.deviceId)) { if (!getSidecar(sidecarId(host.deviceId))) await stopLeftover(host).catch(() => {}); continue; }
    configs.set(host.deviceId, host);
    try { await setup(host); }
    catch (error) {
      await raiseIssue({
        source: sidecarId(host.deviceId), key: "port-in-use", severity: "error",
        title: `Robot brain for ${host.label} can't start`,
        detail: `Home could not prepare the robot app (${(error as Error).message}). Check the internet connection, then turn Robots off and on again.`,
        fix: null,
      });
    }
  }
}
export async function stopRobotHosts(): Promise<void> {
  // All at once: each stop can wait several seconds for its own Bot app to exit.
  await Promise.all([...configs].map(async ([id, host]) => {
    await stopSidecar(sidecarId(id), "robots_off");
    await waitForOwnPortsToClear(host, 3000);
    for (const port of Object.values(host.ports)) await releasePort(port);
    rmSync(pidFile(id), { force: true });
    // Robots off: no stale "stopped" or "can't start" item (its Restart button would be refused anyway).
    resolveIssue(sidecarId(id), "port-in-use");
    resolveIssue(`sidecar:${sidecarId(id)}`, "crashed");
  }));
}
export async function forgetRobotHost(deviceId: string): Promise<void> {
  if (!validId(deviceId)) throw new Error("That is not a robot device id.");
  const id = sidecarId(deviceId);
  const host = configs.get(deviceId);
  await stopSidecar(id, "forgotten");
  if (host) await waitForOwnPortsToClear(host, 3000);
  unregisterSidecar(id);
  for (const port of Object.values(host?.ports ?? {})) await releasePort(port);
  configs.delete(deviceId);
  resolveIssue(id, "port-in-use");
  resolveIssue(`sidecar:${id}`, "crashed");
  const dir = join(roots, deviceId);
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); }
  catch (error) { console.error(`[robot-host] could not remove ${dir}: ${(error as Error).message}. Delete that folder by hand.`); }
}
export function listRobotHostStatusApps(): StatusApp[] {
  if (!robotsEnabled()) return [];
  const persisted = existsSync(roots)
    ? readdirSync(roots, { withFileTypes: true }).filter((x) => x.isDirectory() && validId(x.name)).map((x) => readHost(x.name)).filter((x): x is HostRecord => !!x && !!getDeviceById(x.deviceId))
    : [];
  return persisted.map(statusApp);
}

/** Checks a Quick Connect pairing secret. A match never approves by itself: the caller consumes it once its request exists. */
export function matchHostedRobotSecret(input: { kind: string; pairingSecret?: string }): { personId: string; existingDeviceId: string } | null {
  if (!robotsEnabled() || input.kind !== "robot" || !input.pairingSecret) return null;
  const actual = sha256(input.pairingSecret);
  for (const device of listDevicesByKind("robot")) {
    if (!validId(device.id)) continue;
    const host = readHost(device.id);
    if (!host?.secretHash) continue;
    const expected = Buffer.from(host.secretHash, "hex");
    if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) continue;
    return { personId: device.personId, existingDeviceId: device.id };
  }
  return null;
}
/** Single use: removes the stored hash so the same secret never matches again. */
export function consumeHostedRobotSecret(deviceId: string): void {
  const host = readHost(deviceId);
  if (!host) return;
  delete host.secretHash;
  writeHost(host);
}
