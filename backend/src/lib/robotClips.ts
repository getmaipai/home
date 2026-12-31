import { trackBackgroundWork } from "@/lib/backgroundWork";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { devices, issues, people } from "@/db/schema";
import { publishAssetChanged } from "@/lib/deviceCommands";
import { registerFixHandler, raiseIssue, resolveIssue } from "@/lib/issues";
import { dataDir } from "@/lib/paths";
import { safetySensorMappings, type SafetyAlarmKind } from "@/lib/safetyAlarm";
import { getDeviceSettingValue } from "@/lib/settings";
import { getRobotCheckin } from "@/lib/robotCheckin";
import { speakerAgeBand } from "@/lib/ageBand";
import { VOICE_SETTINGS_KEYS, VOICE_ENGINE_DEFAULT } from "@/settings/voiceKeys";
import { synthesizeRecordedSpeech } from "@/lib/tts";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { floorReason } from "@/lib/robotLineFloor";
import { poolClips, refreshHandlingPool } from "@/lib/robotHandling";
import { makeDir } from "@/lib/classFolders";

export interface RobotClip {
  id: string;
  class: string;
  text: string;
}

export interface RobotClipEntry {
  id: string;
  text: string;
  voice_id: string;
  sha256: string;
  bytes: number;
  licence: string;
  file: string;
}

export interface RobotClipBundle {
  device_id: string;
  bundle_sha256: string;
  clips: RobotClipEntry[];
}

const ROOT = join(dataDir, "robot-clips");
const VOICE_LICENCE = "UNVERIFIED";
const renderFlights = new Map<string, Promise<RobotClipBundle | null>>();

const FIXED_CLIPS: readonly RobotClip[] = [
  { id: "unreachable-1", class: "unreachable", text: "I can't reach your Home right now." },
  { id: "unreachable-2", class: "unreachable", text: "Home isn't answering. I'll keep trying." },
  { id: "unreachable-3", class: "unreachable", text: "I'm on my own for a bit." },
  { id: "reconnect-1", class: "reconnect", text: "I'm back with Home." },
  { id: "reconnect-2", class: "reconnect", text: "Home is answering again." },
  { id: "reconnect-3", class: "reconnect", text: "I'm connected to Home again." },
  { id: "freefall", class: "freefall", text: "I fell. I've switched my motors off." },
  { id: "tipped", class: "tipped", text: "I've tipped over. My motors are off." },
  { id: "rung1-stopped-1", class: "rung1-stopped", text: "Stopped." },
  { id: "rung1-stopped-2", class: "rung1-stopped", text: "All stopped." },
  { id: "rung1-quieter-1", class: "rung1-quieter", text: "Quieter." },
  { id: "rung1-quieter-2", class: "rung1-quieter", text: "I'll be quieter." },
  { id: "alarm-generic", class: "alarm", text: "A home alarm is on." },
];

/** The lines a Reachy Mini keeps on board (its spark/clips pack, ids with dashes). Recorded for boards that check in as "reachy-mini". */
export const REACHY_BOARD = "reachy-mini";
export const REACHY_CLIPS: readonly RobotClip[] = [
  { id: "brain-lost", class: "reachy", text: "I can't reach my brain right now. I'll keep trying." },
  { id: "brain-lost-2", class: "reachy", text: "I can't connect right now. I'll keep trying." },
  { id: "brain-lost-3", class: "reachy", text: "I've lost my connection. Give me a moment." },
  { id: "brain-back", class: "reachy", text: "I'm back." },
  { id: "brain-back-2", class: "reachy", text: "I'm connected again." },
  { id: "brain-back-3", class: "reachy", text: "Okay, I'm back with you." },
  { id: "brain-retry", class: "reachy", text: "Still trying to reconnect." },
  { id: "brain-retry-2", class: "reachy", text: "I'm still trying to get through." },
  { id: "brain-retry-3", class: "reachy", text: "No connection yet. I'm still trying." },
  { id: "cmd-stopped", class: "reachy", text: "Stopped." },
  { id: "cmd-quieter", class: "reachy", text: "Quieter." },
  { id: "cmd-louder", class: "reachy", text: "Louder." },
  { id: "cmd-timer-set", class: "reachy", text: "Timer set for five minutes." },
  { id: "cmd-timer-done", class: "reachy", text: "Your timer is done." },
  { id: "cmd-time-prefix", class: "reachy", text: "It is" },
  { id: "char-0", class: "reachy", text: "zero." },
  { id: "char-1", class: "reachy", text: "one." },
  { id: "char-2", class: "reachy", text: "two." },
  { id: "char-3", class: "reachy", text: "three." },
  { id: "char-4", class: "reachy", text: "four." },
  { id: "char-5", class: "reachy", text: "five." },
  { id: "char-6", class: "reachy", text: "six." },
  { id: "char-7", class: "reachy", text: "seven." },
  { id: "char-8", class: "reachy", text: "eight." },
  { id: "char-9", class: "reachy", text: "nine." },
  { id: "battery-low", class: "reachy", text: "My battery is low." },
  { id: "sleep-going", class: "reachy", text: "Going to sleep now." },
  { id: "hello", class: "reachy", text: "Hi there." },
  { id: "goodbye", class: "reachy", text: "Goodbye for now." },
  { id: "error-generic", class: "reachy", text: "Sorry, something went wrong." },
  { id: "again", class: "reachy", text: "Could you say that again?" },
  { id: "wait", class: "reachy", text: "One moment." },
  { id: "line-carry-1", class: "reachy", text: "Oh, hello up there." },
  { id: "line-carry-2", class: "reachy", text: "I like the view from here." },
  { id: "line-carry-3", class: "reachy", text: "Carry me gently, please." },
  { id: "line-help-1", class: "reachy", text: "Help. I fell over. Can you stand me up?" },
  { id: "line-help-2", class: "reachy", text: "Oops. I tipped over and I can't get up. A hand, please?" },
  { id: "line-help-3", class: "reachy", text: "Hello? I'm on my side. Could someone set me upright?" },
  { id: "line-cant-see-1", class: "reachy", text: "I can't see you. Step in front of me." },
];

const ALARM_LABELS: Record<SafetyAlarmKind, string> = {
  smoke: "Smoke alarm",
  carbon_monoxide: "Carbon monoxide alarm",
  gas: "Gas alarm",
  water_leak: "Water leak alarm",
  alarm_panel: "Alarm panel",
};

export function buildRobotClips(deviceId?: string): RobotClip[] {
  const alarms = safetySensorMappings().map(({ entityId, area, kind }) => {
    const id = `alarm-${kind}-${createHash("sha256").update(entityId).digest("hex").slice(0, 12)}`;
    const label = ALARM_LABELS[kind];
    const text = area ? `${label} in the ${area}.` : `${label}.`;
    return { id, class: "alarm-area", text };
  });
  const reachy = deviceId !== undefined && wantsReachyClips(deviceId) ? [...REACHY_CLIPS, ...poolClips(deviceId)] : [];
  return [...FIXED_CLIPS, ...alarms, ...reachy].sort((a, b) => a.id.localeCompare(b.id));
}

function wantsReachyClips(deviceId: string): boolean {
  if (getRobotCheckin(deviceId)?.board === REACHY_BOARD) return true;
  // Home forgets check-ins on restart; a bundle that had the set keeps it.
  const bundle = safeBundle(deviceId);
  return bundle !== null && bundle.clips.some((entry) => entry.id === "line-carry-1");
}

export { clipTextPassesFloor } from "@/lib/robotLineFloor";

function deviceFolder(deviceId: string): string {
  if (!/^[a-z0-9-]+$/.test(deviceId)) throw new Error("invalid robot device id");
  return join(ROOT, deviceId);
}

export function robotClipBundlePath(deviceId: string): string {
  return join(deviceFolder(deviceId), "bundle.json");
}

export function robotClipBundleExists(deviceId: string): boolean {
  return existsSync(robotClipBundlePath(deviceId));
}

function bundleDigestPath(deviceId: string): string {
  return join(deviceFolder(deviceId), "bundle.sha256");
}

function safeBundle(deviceId: string): RobotClipBundle | null {
  try {
    const manifestBytes = readFileSync(robotClipBundlePath(deviceId));
    const recordedDigest = readFileSync(bundleDigestPath(deviceId), "utf8").trim();
    if (createHash("sha256").update(manifestBytes).digest("hex") !== recordedDigest) return null;
    const raw = JSON.parse(manifestBytes.toString("utf8")) as RobotClipBundle;
    if (raw.device_id !== deviceId || !Array.isArray(raw.clips) || typeof raw.bundle_sha256 !== "string") return null;
    const ordered = [...raw.clips].sort((a, b) => a.id.localeCompare(b.id));
    const expected = createHash("sha256").update(ordered.map((clip) => clip.sha256).join("")).digest("hex");
    if (expected !== raw.bundle_sha256) return null;
    if (ordered.some((clip) => !/^[a-z0-9-]+$/.test(clip.id) || clip.file !== `${clip.id}.wav` || !/^[a-f0-9]{64}$/.test(clip.sha256))) return null;
    return { ...raw, clips: ordered };
  } catch {
    return null;
  }
}

export async function readRobotClipBundle(deviceId: string): Promise<RobotClipBundle | null> {
  return safeBundle(deviceId);
}

export async function robotClipAssetForDevice(deviceId: string): Promise<{
  id: string; file: string; sha256: string; bytes: number; licence: string; kind: "clip_bundle"; available: boolean;
} | null> {
  const bundle = safeBundle(deviceId);
  if (!bundle) {
    if (robotClipBundleExists(deviceId)) await integrityRepair(deviceId, "bundle", "The robot clip manifest is missing or has changed.");
    return null;
  }
  const available = await verifyBundleFiles(deviceId, bundle);
  const path = robotClipBundlePath(deviceId);
  return {
    id: "clip-bundle", file: "bundle.json", sha256: bundle.bundle_sha256,
    bytes: existsSync(path) ? statSync(path).size : 0, licence: VOICE_LICENCE, kind: "clip_bundle", available,
  };
}

async function verifyBytes(path: string, sha256: string, bytes: number): Promise<Uint8Array | null> {
  if (!existsSync(path) || statSync(path).size !== bytes) return null;
  const content = new Uint8Array(await Bun.file(path).arrayBuffer());
  return createHash("sha256").update(content).digest("hex") === sha256 ? content : null;
}

async function verifyBundleFiles(deviceId: string, bundle: RobotClipBundle): Promise<boolean> {
  for (const clip of bundle.clips) {
    if (!(await verifyBytes(join(deviceFolder(deviceId), clip.file), clip.sha256, clip.bytes))) return false;
  }
  return true;
}

async function integrityRepair(deviceId: string, clipId: string, detail: string): Promise<void> {
  const key = `clips:${deviceId}:${clipId}`;
  registerRepair(deviceId);
  await raiseIssue({
    source: "robot-clips", key, severity: "error",
    title: "A robot clip failed its integrity check",
    detail: `${detail} Render the clip bundle again from Repairs.`,
    fix: { label: "Retry robot clip bundle", action: `retry_robot_clips:${deviceId}` },
  });
}

export async function readVerifiedRobotClipAsset(deviceId: string, id: string): Promise<{
  bytes: Uint8Array; sha256: string; contentType: string;
} | null> {
  const bundle = safeBundle(deviceId);
  if (!bundle) {
    if (robotClipBundleExists(deviceId)) await integrityRepair(deviceId, "bundle", "The robot clip manifest is missing or has changed.");
    return null;
  }
  if (id === "clip-bundle") {
    if (!(await verifyBundleFiles(deviceId, bundle))) {
      await integrityRepair(deviceId, "bundle", "The robot clip bundle contains a missing or changed clip.");
      return null;
    }
    const path = robotClipBundlePath(deviceId);
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    const recordedDigest = readFileSync(bundleDigestPath(deviceId), "utf8").trim();
    if (createHash("sha256").update(bytes).digest("hex") !== recordedDigest) {
      await integrityRepair(deviceId, "bundle", "The robot clip manifest changed while it was being read.");
      return null;
    }
    return { bytes, sha256: bundle.bundle_sha256, contentType: "application/json" };
  }
  if (!id.startsWith("clip:")) return null;
  const clipId = id.slice("clip:".length);
  const clip = bundle.clips.find((entry) => entry.id === clipId);
  if (!clip) return null;
  const bytes = await verifyBytes(join(deviceFolder(deviceId), clip.file), clip.sha256, clip.bytes);
  if (!bytes) {
    await integrityRepair(deviceId, clip.id, "A robot clip file is missing or has changed.");
    return null;
  }
  return { bytes, sha256: clip.sha256, contentType: "audio/wav" };
}

function registerRepair(deviceId: string): void {
  registerFixHandler(`retry_robot_clips:${deviceId}`, async () => { await renderClipBundle(deviceId); });
}

function issueKey(deviceId: string, clipId: string): string {
  return `clips:${deviceId}:${clipId}`;
}

async function raiseClipIssue(deviceId: string, clip: RobotClip, reason: string, severity: "warning" | "error"): Promise<void> {
  registerRepair(deviceId);
  const alarm = clip.class === "alarm-area";
  await raiseIssue({
    source: "robot-clips", key: issueKey(deviceId, clip.id), severity,
    title: alarm ? "A safety alarm line was not made" : "A robot clip was not made",
    detail: alarm
      ? `The alarm line for this sensor was not made because ${reason}. Rename its area in Settings, Devices, then retry the bundle.`
      : `The ${clip.class} clip was not made because ${reason}. Retry the bundle from Repairs.`,
    fix: { label: "Retry robot clip bundle", action: `retry_robot_clips:${deviceId}` },
  });
}

export function adultVoice(deviceId: string): string {
  const robot = db.select({ personId: devices.personId }).from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.kind, "robot"))).get();
  const defaultVoice = String(VOICE_SETTINGS_KEYS.find((key) => key.key === "tts.voice_id")?.default ?? "");
  if (!robot?.personId) return defaultVoice;
  const person = db.select().from(people)
    .where(and(eq(people.id, robot.personId), eq(people.enabled, true), isNull(people.deletedAt))).get();
  if (!person) return defaultVoice;
  // A minor's private tts.voice_id never reaches a robot's clips; only the voice chosen on the device applies (a preset or, since AUDIO-PARITY-01 V4, a voice made from a clip).
  if (speakerAgeBand(person, new Date()) !== "adult") {
    const robotVoice = getDeviceSettingValue(deviceId, "robot.voice.id");
    return typeof robotVoice === "string" && robotVoice ? robotVoice === VOICE_ENGINE_DEFAULT ? defaultVoice : robotVoice : defaultVoice;
  }
  return voiceForSpeech({ actor: person, deviceId });
}

function atomicWrite(path: string, bytes: Uint8Array): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, path);
}

async function render(deviceId: string): Promise<RobotClipBundle | null> {
  const folder = deviceFolder(deviceId);
  makeDir(folder, { recursive: true });
  const voice = adultVoice(deviceId);
  const rendered: Array<{ clip: RobotClip; bytes: Uint8Array; sha256: string }> = [];
  let synthesisFailed = false;
  for (const clip of buildRobotClips(deviceId)) {
    const reason = floorReason(clip.text);
    if (reason) {
      await raiseClipIssue(deviceId, clip, reason, "warning");
      continue;
    }
    try {
      const result = await synthesizeRecordedSpeech(clip.text, voice);
      if (!result.ok) {
        synthesisFailed = true;
        await raiseClipIssue(deviceId, clip, "the local voice engine is not available", "error");
        continue;
      }
      const bytes = new Uint8Array(await new Response(result.value.stream).arrayBuffer());
      rendered.push({ clip, bytes, sha256: createHash("sha256").update(bytes).digest("hex") });
    } catch {
      synthesisFailed = true;
      await raiseClipIssue(deviceId, clip, "the local voice engine stopped while making the line", "error");
    }
  }
  if (synthesisFailed) return safeBundle(deviceId);

  const entries: RobotClipEntry[] = rendered.map(({ clip, bytes, sha256 }) => ({
    id: clip.id, text: clip.text, voice_id: voice, sha256, bytes: bytes.byteLength,
    licence: VOICE_LICENCE, file: `${clip.id}.wav`,
  }));
  const bundleSha = createHash("sha256").update([...entries].sort((a, b) => a.id.localeCompare(b.id)).map((entry) => entry.sha256).join("")).digest("hex");
  const bundle: RobotClipBundle = { device_id: deviceId, bundle_sha256: bundleSha, clips: entries.sort((a, b) => a.id.localeCompare(b.id)) };
  const previous = safeBundle(deviceId);
  for (const { clip, bytes } of rendered) atomicWrite(join(folder, `${clip.id}.wav`), bytes);
  const manifestBytes = new TextEncoder().encode(`${JSON.stringify(bundle, null, 2)}\n`);
  atomicWrite(robotClipBundlePath(deviceId), manifestBytes);
  atomicWrite(bundleDigestPath(deviceId), new TextEncoder().encode(`${createHash("sha256").update(manifestBytes).digest("hex")}\n`));
  const currentClips = buildRobotClips(deviceId);
  const currentIds = new Set(currentClips.map((clip) => clip.id));
  for (const clip of currentClips) {
    if (floorReason(clip.text) === null) await resolveIssue("robot-clips", issueKey(deviceId, clip.id));
  }
  for (const issue of db.select({ key: issues.key }).from(issues).where(eq(issues.source, "robot-clips")).all()) {
    const prefix = `clips:${deviceId}:`;
    if (issue.key.startsWith(prefix) && !currentIds.has(issue.key.slice(prefix.length))) await resolveIssue("robot-clips", issue.key);
  }
  await resolveIssue("robot-clips", issueKey(deviceId, "bundle"));
  if (previous?.bundle_sha256 !== bundleSha) publishAssetChanged(bundleSha, deviceId);
  return bundle;
}

export function renderClipBundle(deviceId: string): Promise<RobotClipBundle | null> {
  const existing = renderFlights.get(deviceId);
  if (existing) return existing;
  // Tracked: several callers fire and forget, and an untracked render spoke into a later test file's engine.
  const flight = trackBackgroundWork(render(deviceId).finally(() => renderFlights.delete(deviceId)));
  renderFlights.set(deviceId, flight);
  return flight;
}

const boardCheckAt = new Map<string, number>();
const BOARD_CHECK_GAP_MS = 10 * 60_000;
/** Whether the recorded bundle already carries every on-board line, by id and by text. */
function bundleCarriesBoardSet(deviceId: string): boolean {
  const bundle = safeBundle(deviceId);
  if (!bundle) return false;
  const wanted = [...REACHY_CLIPS, ...poolClips(deviceId)];
  return wanted.every((clip) => bundle.clips.some((entry) => entry.id === clip.id && entry.text === clip.text));
}
/** Called on every robot check-in: a Reachy Mini whose bundle lacks its on-board lines gets the bundle recorded, at most once every ten minutes. */
export function ensureBoardClips(deviceId: string, now = Date.now()): void {
  if (getRobotCheckin(deviceId)?.board !== REACHY_BOARD) return;
  const last = boardCheckAt.get(deviceId);
  if (last !== undefined && now - last < BOARD_CHECK_GAP_MS) return;
  boardCheckAt.set(deviceId, now);
  // The handling pool is written fresh once a day, so a check-in may find new lines before it renders.
  void trackBackgroundWork(refreshHandlingPool(deviceId, { now }).then((changed) => {
    if (changed || !bundleCarriesBoardSet(deviceId)) return renderClipBundle(deviceId);
    return null;
  }).catch(() => { console.error("[robot-clips] check-in render failed; check Repairs to retry the bundle"); }));
}
export function clipRenderRunning(deviceId: string): boolean { return renderFlights.has(deviceId); }
export function __resetBoardClipChecksForTests(): void { boardCheckAt.clear(); }
