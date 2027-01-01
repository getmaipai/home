// Session F, step 6: the household's own device inventory (wave-2's F-
// to-E contract: "GET /api/devices, DELETE /api/devices/:id"). Scoped to
// the signed-in person's own paired devices, same personal-Profile-page
// scope BACKLOG.md's "Sessions per device under Profile with revoke"
// describes - not a household-wide admin view (that's a later, undecided
// feature; nothing in this wave's contract asks for one).
import { bodyLimit } from "hono/body-limit";
import { robotSource, takeIn } from "@/lib/perception/intake";
import { registerHandoffRoutes, requireChannelDevice } from "@/routes/handoff";
import { getCookie } from "hono/cookie";
import { createRoute, z } from "@hono/zod-openapi";
import { upgradeWebSocket } from "hono/bun";
import { db } from "@/db";
import { people, personCredentials, robotPasswordReveals } from "@/db/schema";
import { eq } from "drizzle-orm";
import { clearFailedAttempts, currentLockout } from "@/lib/credentialLockout";
import { verifyAgainstRecord } from "@/lib/secretCheck";
import { getClientIp, throttleCheck } from "@/lib/secretThrottle";
import { tryConsume } from "@/lib/rateLimiter";
import { randomSuffix } from "@/lib/id";
import { apiRouter, errorResponses, idParamSchema, respond, refuseWith } from "@/lib/openapi";
import { acceptFrame, acceptSpeakingFrame, isJpeg, MAX_FRAME_BYTES, notePresence, robotVisionMode, tellableFaces } from "@/lib/robotVision";
import { currentPlace } from "@/lib/placeRoom";
import { deliver } from "@/lib/findAim";
import { captureFindFrame, findCaptureArmed } from "@/lib/findCapture";
import { noteOrdinaryPicture } from "@/lib/placeSighting";
import { getStackClient } from "@/lib/stackEngine";
import { clearSharedLook, noteSharedLook, sharedLookLine } from "@/lib/perception/sharedLook";
import { acceptSurveyFrame, finishSurvey } from "@/lib/placeSurvey";
import "@/lib/robotFaces";
import { LIVE_VIEW_CONTENT_TYPE, getLiveView, liveViewAdmits, liveViewStream, pushLiveFrame, startLiveView, stopLiveView } from "@/lib/liveView";
import { requireAuth, requireRole, requireDeviceSession, resolveHumanSession } from "@/middleware/auth";
import { mediaBandOf } from "@/lib/media/band";
import { mayHoldMediaOffline, listDevicesForPerson, listDevicesByKind, deleteDevice, getDeviceById, setDeviceOfflineScope, updateDevice, addDeviceCapability, mergeReportedCapabilities } from "@/lib/devices";
import { forgetRobotSocketAddress, getDeviceState, getPendingMotorRebootOffer, getRobotSocketAddress, markMotorRebootAnswered, recordRobotMood, recordRobotSocketAddress, resolveRequestDevice, stateForViewer, upsertDeviceState } from "@/lib/deviceStates";
import { speakerAgeBand } from "@/lib/ageBand";
import { countsPerDay, resetTuning, tunedOffsetMs } from "@/lib/robotAddressedLog";
import { ROBOT_SELF_TUNE_KEY } from "@/settings/robotAddressedKeys";
import { RobotPulse } from "@maipai/spec/gen/ts/robot-pulse.js";
import { RobotState } from "@maipai/spec/gen/ts/robot-state.js";
import { discoverRobots } from "@/lib/robotDiscovery";
import { ROBOT_BODIES } from "@maipai/spec/records/robot.js";
import { rotateRobotPassword, readRobotHostKey, RobotPasswordRotationError } from "@/lib/robotSsh";
import { storeRobotCredential, hasRotatedRobotCredential, getRobotCredential, getRobotCredentialForHostKey, getRobotCredentialsForHostKey } from "@/lib/robotCredentials";
import { ensureRobotAssets, isRobotAssetAvailable, readVerifiedRobotAsset, robotAssetById, ROBOT_ASSETS } from "@/lib/robotAssets";
import { ensureBoardClips, readRobotClipBundle, readVerifiedRobotClipAsset, robotClipAssetForDevice, robotClipBundleExists, adultVoice } from "@/lib/robotClips";
import { HANDLING_EVENTS, liveHandlingLine } from "@/lib/robotHandling";
import { noteRobotActivity } from "@/lib/robotDemoMode";
import { closeDeviceCommandChannel, deviceCommandWebSocket, issueDeviceCommand, sendEphemeralDeviceCommand } from "@/lib/deviceCommands";
import { listHubEndpoints } from "@/lib/hubEndpoints";
import { getHubInstanceId } from "@/lib/hubIdentity";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { soundListeningNow, DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY, ambientAllowedFor } from "@/settings/ambientKeys";
import { MAX_REACTION_CLIP_BYTES, reactionFollowingOn, takeReactionClip } from "@/lib/perception/reactionListening";
import { robotLinkChoices } from "@/lib/robotLinkChoices";
import { companionsForControls, robotCompanionOf, robotControlsOf } from "@/lib/robotCompanion";
import { mayUseCompanion } from "@/lib/companionsApp";
import { resolvePersona } from "@/lib/persona";
import { robotSpeaking } from "@/lib/voiceForSpeech";
import { getHouseholdCompanion } from "@/lib/householdCompanions";
import { listRobotPeople } from "@/lib/robotPeople";
import { acceptRobotSelfTestResult, startRobotSelfTest } from "@/lib/robotSelfTestRuns";
import { robotSelfTestPartsFor } from "@/wire";
import { RobotSelfTestResult } from "@maipai/spec/gen/ts/robot-self-test-result.js";
import { forgetRobotHost } from "@/lib/robotHost";
import { getRobotCheckin, recordRobotCheckin, type RobotCheckin } from "@/lib/robotCheckin";
import { noteRobotCheckinStatus, noteRobotPulse, noteRobotStateFrame } from "@/lib/robotStatusHistory";
import { apiError } from "@/lib/apiErrorCopy";
import { isOwnerOrAdmin } from "@/lib/access";
import { DASHBOARD_URL_MAX, parseDashboardUrl } from "@/lib/dashboardUrl";
import { attentionFor, noteRobotSpoke } from "@/lib/attentiveListening";
import { raiseNotice, resolveNotice, dispatchRobotNoticesInBackground } from "@/lib/robotNoticeQueue";
import { noteRobotPower } from "@/lib/robotNoticeBattery";
import { noteRobotHealth } from "@/lib/robotHealth";
import { StackError } from "@/lib/stack/errors";
import { getRobotHostRecord } from "@/lib/robotHost";

import { createHash } from "node:crypto";
import { botReleaseVersion, ensureStackChanFirmware } from "@/lib/botRelease";
import { verifiedFlashPart, verifiedStackChanManifest } from "@/lib/stackchanInstall";

export const devicesRoutes = apiRouter();

// The only robot-opened hub command channel. Authentication is the same
// session cookie minted by /api/auth/devices/redeem; no robot credential or
// transport library is added here.
devicesRoutes.get(
  "/me/events",
  requireChannelDevice,
  upgradeWebSocket((c) => {
    const channel = c.get("channelDevice");
    return channel ? deviceCommandWebSocket(channel.id, c.req.header("last-event-id"), channel.screen) : {};
  }),
);
registerHandoffRoutes(devicesRoutes);

const DeviceSchema = z.object({
  id: z.string(),
  kind: z.enum(["robot", "pod", "tv", "phone", "desktop", "browser"]),
  name: z.string(),
  area: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  /** Robots only: the body reports the unit connected right now (last seen alone also moves when the body calls the hub). */
  online: z.boolean().optional(),
  createdAt: z.string(),
  ipAddress: z.string().optional(),
  /** Owner or admin only, and only when set: the device's own server dashboard (http or https). */
  dashboard_url: z.string().optional(),
  // ROBOT-ADMIN-PLACE-01: a robot is a household member like a pet; everyone sees who owns it.
  ownerName: z.string().optional(),
  ownerId: z.string().optional(),
  // A code review (2026-09-28): stored on pairing (createDevice) but never
  // surfaced before now - ROBOT-CARD-01 (not yet built) is what actually
  // renders it; carried here so that page has something to read once it
  // exists.
  capabilities: z.array(z.string()),
  offlineScope: z.array(z.enum(["media.offline", "offline.records"])),
  /** A live sign that this device is listening for household sounds now (a sign only: no sound name, no history). */
  listening: z.boolean().optional(),
  state: z.object({
    activity: RobotState.shape.activity,
    muted: z.boolean(),
    tracking: z.boolean(),
    on_battery: z.boolean().nullable(),
    battery_level: z.number().nullable(),
    daemon_version: z.string().nullable(),
    app_version: z.string().nullable(),
    motion: RobotState.shape.motion,
    put_down_count: RobotState.shape.put_down_count,
    motors_latched: RobotState.shape.motors_latched,
    motors_stuck: RobotState.shape.motors_stuck,
    motors_reboot_offer: RobotState.shape.motors_reboot_offer,
    thermal: RobotState.shape.thermal,
    reachable: z.boolean(),
    unreachableSince: z.string().nullable(),
  }).nullable(),
});

function listeningFor(d: { id: string; kind: string }): boolean {
  return soundListeningNow({ householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY), deviceMode: getDeviceSettingValue(d.id, DEVICE_AMBIENT_KEY), deviceKind: d.kind });
}

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Devices"],
  summary: "Devices paired to my own profile",
  middleware: [requireAuth] as const,
  request: { query: z.object({ kind: DeviceSchema.shape.kind.optional() }) },
  responses: {
    200: { content: { "application/json": { schema: z.array(DeviceSchema) } }, description: "Every device with a live or once-live token paired to me." },
  },
});
devicesRoutes.openapi(listRoute, (c) => {
  const actor = c.get("person");
  const { kind } = c.req.valid("query");
  const devices = listDevicesForPerson(actor.id).filter((device) => kind === undefined || device.kind === kind);
  return c.json(
    devices.map((d) => ({ id: d.id, kind: d.kind, name: d.name, area: d.area, lastSeenAt: d.lastSeenAt, ...(d.kind === "robot" ? { online: getRobotCheckin(d.id)?.online ?? false } : {}), createdAt: d.createdAt, ...(d.kind === "robot" && isOwnerOrAdmin(actor) && getRobotSocketAddress(d.id) ? { ipAddress: getRobotSocketAddress(d.id)! } : {}), ...(isOwnerOrAdmin(actor) && d.dashboardUrl ? { dashboard_url: d.dashboardUrl } : {}), capabilities: d.capabilities, offlineScope: d.offlineScope as Array<"media.offline" | "offline.records">, listening: listeningFor(d), state: d.kind === "robot" ? stateForViewer(getDeviceState(d.id), actor) : null })),
    200,
  );
});

// ROBOT-DEVICE-01: household-wide, unlike listRoute above - Quick Connect
// mints a robot's device under whichever admin approved the pairing, so a
// different admin still needs to find it here to rotate its password.
const listRobotsRoute = createRoute({
  method: "get",
  path: "/robots",
  tags: ["Devices"],
  summary: "Every paired robot, household-wide, with who owns each (anyone signed in)",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(DeviceSchema) } }, description: "Every device of kind \"robot\", regardless of who paired it." },
  },
});
devicesRoutes.openapi(listRobotsRoute, (c) => {
  const viewer = c.get("person");
  const admin = isOwnerOrAdmin(viewer);
  const robots = listDevicesByKind("robot");
  const ownerNames = new Map(db.select({ id: people.id, name: people.displayName }).from(people).all().map((row) => [row.id, row.name] as const));
  return c.json(
    robots.map((d) => {
      const companion = robotCompanionOf(d.id);
      const guise = typeof getDeviceSettingValue(d.id, "robot.companion.guise") === "string" ? String(getDeviceSettingValue(d.id, "robot.companion.guise")) : "";
      const companionUsable = companion && mayUseCompanion(viewer, resolvePersona(companion.id)) ? companion : null;
      const spoken = robotSpeaking(viewer, d.id, robotControlsOf(d.id));
      const speaking = { voice_id: spoken.voice_id, source: spoken.source, ...(spoken.source === "companion" && spoken.companion_id ? { companion_name: getHouseholdCompanion(spoken.companion_id)?.companion?.display_name ?? spoken.companion_id } : {}) };
      const faceColor = getDeviceSettingValue(d.id, "robot.face.color");
      const night = getDeviceSettingValue(d.id, "robot.night.mode");
      return { id: d.id, kind: d.kind, name: d.name, area: d.area, lastSeenAt: d.lastSeenAt, ...(d.kind === "robot" ? { online: getRobotCheckin(d.id)?.online ?? false } : {}), createdAt: d.createdAt, ...(admin && getRobotSocketAddress(d.id) ? { ipAddress: getRobotSocketAddress(d.id)! } : {}), ...(admin && d.dashboardUrl ? { dashboard_url: d.dashboardUrl } : {}), ...(ownerNames.has(d.personId) ? { ownerName: ownerNames.get(d.personId)!, ownerId: d.personId } : {}), capabilities: d.capabilities, offlineScope: d.offlineScope as Array<"media.offline" | "offline.records">, listening: listeningFor(d), state: stateForViewer(getDeviceState(d.id), viewer), ...(companionUsable ? { companion_id: companionUsable.id, companion_name: companionUsable.name, ...(typeof faceColor === "string" ? { face_color: faceColor } : {}), ...(typeof night === "boolean" ? { night } : {}), speaking } : {}) };
    }),
    200,
  );
});

// Talk timing step 4: how often a robot answered wrongly or stayed quiet when it should have spoken. Counts only, never words.
const talkTimingParams = z.object({ id: z.string() });
const talkTimingRoute = createRoute({
  method: "get", path: "/robots/{id}/talk-timing", tags: ["Devices"], summary: "False replies and misses per day for one robot (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: talkTimingParams, query: z.object({ days: z.coerce.number().int().min(1).max(30).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ days: z.array(z.object({ day: z.string(), decisions: z.number().int(), answers: z.number().int(), falseReplies: z.number().int(), misses: z.number().int() })), followUpOffsetMs: z.number().int(), selfTune: z.boolean() }) } }, description: "Per day counts, newest first." }, ...errorResponses({ 404: "Robot not found" }) },
});
devicesRoutes.openapi(talkTimingRoute, (c) => {
  const { id } = c.req.valid("param");
  if (getDeviceById(id)?.kind !== "robot") return c.json({ error: "That robot could not be found." }, 404);
  const { days } = c.req.valid("query");
  return c.json({ days: countsPerDay(id, days ?? 14, Date.now()), followUpOffsetMs: tunedOffsetMs(id), selfTune: getDeviceSettingValue(id, ROBOT_SELF_TUNE_KEY) === true }, 200);
});
const talkTimingResetRoute = createRoute({
  method: "post", path: "/robots/{id}/talk-timing/reset", tags: ["Devices"], summary: "Put a robot's learned answer timing back to the defaults (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: talkTimingParams },
  responses: { 200: { content: { "application/json": { schema: z.object({ dropped: z.number().int() }) } }, description: "Labels dropped from the tuning." }, ...errorResponses({ 404: "Robot not found" }) },
});
devicesRoutes.openapi(talkTimingResetRoute, (c) => {
  const { id } = c.req.valid("param");
  if (getDeviceById(id)?.kind !== "robot") return c.json({ error: "That robot could not be found." }, 404);
  return c.json({ dropped: resetTuning(id) }, 200);
});

const updateMyStateRoute = createRoute({
  method: "put",
  path: "/me/state",
  tags: ["Devices"],
  summary: "Report the current state of this paired robot",
  middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: RobotState } } } },
  responses: {
    204: { description: "State frame accepted." },
    ...errorResponses({ 400: "Malformed state frame", 401: "Not signed in at all", 403: "Signed in, but not a robot device" }),
  },
});
devicesRoutes.openapi(updateMyStateRoute, (c) => {
  const device = resolveRequestDevice(c);
  if (!device) return c.json({ error: "Not signed in" }, 401);
  recordRobotSocketAddress(c, device.id);
  upsertDeviceState(device.id, c.req.valid("json"));
  // A robot that sends a mood has a care mood, whichever way it reports (state frame here, check-in below).
  if (c.req.valid("json").mood) addDeviceCapability(device.id, "care_mood");
  if (c.req.valid("json").capabilities) mergeReportedCapabilities(device.id, c.req.valid("json").capabilities!);
  noteRobotStateFrame(device.id, c.req.valid("json"));
  noteRobotPower(device.id, c.req.valid("json").power);
  noteRobotHealth(device.id, c.req.valid("json").health);
  dispatchRobotNoticesInBackground();
  return c.body(null, 204);
});

// ROBOT-PULSE-01: the robot's pulse (spec RobotPulse) on its own session. Full on connect and on a change, a keepalive otherwise.
const pulseRoute = createRoute({
  method: "put", path: "/me/pulse", tags: ["Devices"], summary: "Report this paired robot's pulse",
  middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: RobotPulse } } } },
  responses: {
    204: { description: "Pulse accepted." },
    ...errorResponses({ 400: "Malformed pulse", 401: "Not signed in at all", 403: "Signed in, but not a robot device", 409: "Home has no full pulse from this robot to hold a keepalive against" }),
  },
});
devicesRoutes.openapi(pulseRoute, (c) => {
  const device = resolveRequestDevice(c);
  if (!device) return c.json({ error: "Not signed in" }, 401);
  recordRobotSocketAddress(c, device.id);
  if (noteRobotPulse(device.id, c.req.valid("json")) === "send_full") {
    return c.json({ error: "Home has no full pulse from this robot yet, so a keepalive says nothing. Send a full pulse." }, 409);
  }
  dispatchRobotNoticesInBackground();
  return c.body(null, 204);
});

// The body's report is telemetry: a field it cannot fill (or fills with a value this schema does not know) becomes null instead of
// refusing the whole report, so the robot page never loses its status over one odd reading.
const loose = <T extends z.ZodTypeAny>(schema: T) => schema.nullable().catch(null);
const robotCheckinSchema = z.object({
  device_id: z.string().max(128).nullable().catch(null).transform((v) => v ?? ""), board: z.string().max(64).catch("m5stack-stack-chan"), online: z.boolean().catch(false),
  last_seen: z.string().datetime({ offset: true }), connected_since: loose(z.string().datetime({ offset: true })),
  ip: loose(z.string().max(64)), firmware_version: loose(z.string().max(64)), bot_version: loose(z.string().max(64)),
  rssi: loose(z.number().int()), signal: z.enum(["strong", "medium", "weak"]).nullable().catch(null),
  timers_active: loose(z.number().int().nonnegative()), self_restarts: loose(z.number().int().nonnegative()), heal_hold: loose(z.boolean()), mic_level: loose(z.number().int()),
  free_heap_internal: loose(z.number().int().nonnegative()), free_heap_min: loose(z.number().int().nonnegative()), psram_free: loose(z.number().int().nonnegative()),
  boot_reason: loose(z.number().int()), crash_resets: loose(z.number().int().nonnegative()),
  battery_level: loose(z.number().int().min(0).max(100)), charging: loose(z.boolean()),
  activity: z.enum(["asleep", "awake"]).nullable().catch(null),
  updating: loose(z.boolean()), update_progress: loose(z.number().int().min(0).max(100)),
  wifi_saved: loose(z.array(z.string().max(32)).max(10)), link_encrypted: loose(z.boolean()),
  link_path: z.enum(["home", "away", "other"]).nullable().catch(null), link_state: loose(z.string().max(32)), link_attempt: loose(z.number().int().nonnegative()),
});
const robotCheckinRoute = createRoute({
  method: "put", path: "/me/checkin", tags: ["Devices"], summary: "Report the current StackChan check-in",
  middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: z.record(z.string(), z.unknown()).openapi({ description: "The body's check-in report; fields are listed in docs/dev/robot-checkin in the bot repository. Unknown or odd readings become null." }) } } } },
  responses: { 204: { description: "Check-in accepted." }, ...errorResponses({ 400: "Malformed check-in", 401: "Not signed in", 403: "Not a robot device" }) },
});

type FirmwareVersion = { core: [number, number, number]; prerelease: string[] | null };
function parseFirmwareSemver(value: string): FirmwareVersion | null {
  const normalized = value.replace(/-stackchan$/, "");
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(normalized);
  if (!match) return null;
  const prerelease = match[4]?.split(".") ?? null;
  if (prerelease?.some((part) => !part || (/^\d+$/.test(part) && part.length > 1 && part.startsWith("0")))) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease };
}
function semverGreater(a: FirmwareVersion, b: FirmwareVersion): boolean {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i]! > b.core[i]!;
  if (a.prerelease === null) return b.prerelease !== null;
  if (b.prerelease === null) return false;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    const left = a.prerelease[i]; const right = b.prerelease[i];
    if (left === undefined) return false;
    if (right === undefined) return true;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left); const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return Number(left) > Number(right);
    if (leftNumeric !== rightNumeric) return !leftNumeric;
    return left > right;
  }
  return false;
}
const firmwareUpdatePath = "/me/firmware-update";
const firmwareUpdateRoute = createRoute({
  method: "get", path: firmwareUpdatePath, tags: ["Devices"], summary: "Check for a verified StackChan firmware update",
  middleware: [requireDeviceSession("robot")] as const,
  request: { query: z.object({ current: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ available: z.boolean(), version: z.string().optional(), sha256: z.string().optional(), size: z.number().int().optional(), reason: z.enum(["up_to_date", "no_firmware", "manifest_unverified", "bad_current"]).optional() }) } }, description: "Verified firmware update status." } },
});
devicesRoutes.openapi(firmwareUpdateRoute, async (c) => {
  const current = parseFirmwareSemver(c.req.valid("query").current);
  if (!current) return c.json({ available: false as const, reason: "bad_current" as const }, 200);
  try { await ensureStackChanFirmware(); } catch { return c.json({ available: false as const, reason: "no_firmware" as const }, 200); }
  let manifest: Awaited<ReturnType<typeof verifiedStackChanManifest>>["manifest"];
  let releaseDir: string;
  try { ({ manifest, releaseDir } = await verifiedStackChanManifest()); }
  catch { return c.json({ available: false as const, reason: "manifest_unverified" as const }, 200); }
  const part = manifest.builds.flatMap((build) => build.parts).find((item) => item.path === "maipai-stackchan.bin");
  if (!part) return c.json({ available: false as const, reason: "manifest_unverified" as const }, 200);
  try { if (!verifiedFlashPart(manifest, releaseDir, part.path)) throw new Error("missing"); }
  catch { return c.json({ available: false as const, reason: "manifest_unverified" as const }, 200); }
  const version = botReleaseVersion();
  const latest = parseFirmwareSemver(version);
  if (!latest || !semverGreater(latest, current)) return c.json({ available: false as const, reason: "up_to_date" as const }, 200);
  return c.json({ available: true as const, version, sha256: part.sha256, size: part.size }, 200);
});

const firmwareAppRoute = createRoute({ method: "get", path: "/me/firmware-update/app.bin", tags: ["Devices"], summary: "Download the verified StackChan OTA app", middleware: [requireDeviceSession("robot")] as const, responses: { 200: { description: "Verified OTA app bytes." }, 404: { description: "No verified app is available." } } });
devicesRoutes.openapi(firmwareAppRoute, async (c) => {
  try {
    const { manifest, releaseDir } = await verifiedStackChanManifest();
    const part = manifest.builds.flatMap((build) => build.parts).find((item) => item.path === "maipai-stackchan.bin");
    if (!part) return c.text("Firmware app not found", 404);
    const bytes = verifiedFlashPart(manifest, releaseDir, part.path);
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== part.sha256) return c.text("Firmware app not found", 404);
    return new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) } });
  } catch { return c.text("Firmware app not found", 404); }
});
devicesRoutes.openapi(robotCheckinRoute, (c) => {
  const parsed = robotCheckinSchema.safeParse(c.req.valid("json"));
  if (!parsed.success) return c.json({ error: "The check-in needs a last_seen time. Send an ISO time with it." }, 400);
  const body = parsed.data as RobotCheckin;
  const device = resolveRequestDevice(c);
  if (!device) return c.json({ error: "Not signed in" }, 401);
  // body.device_id is the unit's MAC; the signed-in robot session decides which device this report belongs to.
  recordRobotCheckin(device.id, body, device.personId);
  noteRobotCheckinStatus(device.id, body);
  // A robot may report where its own server dashboard is; only a valid http or https address is kept.
  // An empty report means the robot's dashboard is stopped, so the link is cleared; an absent or invalid one changes nothing.
  const rawDashboard = (c.req.valid("json") as Record<string, unknown>).dashboard_url;
  const reportedDashboard = parseDashboardUrl(rawDashboard);
  if (reportedDashboard && reportedDashboard !== device.dashboardUrl) updateDevice(device.id, { dashboardUrl: reportedDashboard });
  else if (typeof rawDashboard === "string" && rawDashboard.trim() === "" && device.dashboardUrl) updateDevice(device.id, { dashboardUrl: null });
  // MOOD-01: a body that reports through its check-in sends its care mood here; reporting one is how it says it has one.
  if (recordRobotMood(device.id, (c.req.valid("json") as Record<string, unknown>).mood)) addDeviceCapability(device.id, "care_mood");
  ensureBoardClips(device.id);
  noteRobotActivity(device.id, body.activity);
  return c.body(null, 204);
});

const selfTestResultRoute = createRoute({
  method: "post", path: "/me/self-test/{run_id}", tags: ["Devices"],
  summary: "Return one part self-test result to the waiting hub request",
  middleware: [requireDeviceSession("robot")] as const,
  request: { params: z.object({ run_id: z.string().min(1).max(64) }), body: { content: { "application/json": { schema: RobotSelfTestResult } } } },
  responses: { 204: { description: "Result accepted." }, ...errorResponses({ 400: "Invalid result", 401: "Not signed in", 403: "Not a robot device", 404: "Unknown or expired test" }) },
});
devicesRoutes.openapi(selfTestResultRoute, (c) => {
  const result = c.req.valid("json");
  if (result.run_id !== c.req.valid("param").run_id) return c.json({ error: "Unknown or expired test" }, 404);
  const accepted = acceptRobotSelfTestResult(c.get("deviceId"), result);
  if (accepted === "invalid") return c.json({ error: "Invalid result" }, 400);
  if (accepted === "unknown") return c.json({ error: "Unknown or expired test" }, 404);
  return c.body(null, 204);
});

const selfTestRoute = createRoute({
  method: "post", path: "/{id}/self-test", tags: ["Devices"],
  summary: "Test one reported part of a paired robot",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParamSchema("id", "device-a1b2c3"), body: { content: { "application/json": { schema: z.object({ part: z.enum(["speaker", "face", "head", "lights", "mic"]) }) } } } },
  responses: {
    200: { content: { "application/json": { schema: RobotSelfTestResult } }, description: "The robot's pass or fail result." },
    ...errorResponses({ 400: "Part was not reported", 403: "Admin only", 404: "No such robot" }),
    409: { content: { "application/json": { schema: z.object({ code: z.literal("robot_offline"), lastSeenAt: z.string().nullable(), error: z.string() }) } }, description: "The robot is not reachable." },
    504: { content: { "application/json": { schema: z.object({ code: z.literal("robot_no_answer"), error: z.string() }) } }, description: "The robot did not answer before the test timed out." },
  },
});
devicesRoutes.openapi(selfTestRoute, async (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const device = getDeviceById(id);
  if (!device || (device.personId !== actor.id && !isOwnerOrAdmin(actor))) return c.json({ error: "No such robot" }, 404);
  if (device.kind !== "robot") return c.json({ error: "No such robot" }, 404);
  const { part } = c.req.valid("json");
  if (!robotSelfTestPartsFor(device).includes(part)) return c.json(apiError("robot_part_unreported"), 400);
  const state = getDeviceState(device.id);
  if (!state?.reachable) {
    const lastSeenAt = state?.unreachableSince ?? device.lastSeenAt;
    // The clock time is left to the page, which knows the viewer's time zone.
    return c.json(apiError("robot_offline", { lastSeenAt }), 409);
  }
  const run = startRobotSelfTest(device.id, part);
  const result = await run.result;
  if (!result) return c.json(apiError("robot_no_answer"), 504);
  return c.json(result, 200);
});

const PatchDeviceSchema = z.object({
  name: z.string().trim().min(1, "A name is 1 to 60 characters.").max(60, "A name is 1 to 60 characters.").optional(),
  area: z.string().trim().min(1, "An area is 1 to 60 characters.").max(60, "An area is 1 to 60 characters.").nullable().optional(),
  dashboard_url: z.string().trim().max(DASHBOARD_URL_MAX, "A dashboard address is at most 200 characters.").refine((value) => parseDashboardUrl(value) !== null, "A dashboard address starts with http:// or https://.").nullable().optional(),
}).refine((body) => body.name !== undefined || body.area !== undefined || body.dashboard_url !== undefined, { message: "Provide a name, area or dashboard address." });
const patchDeviceRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Devices"],
  summary: "Update a paired device's name or area",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParamSchema("id", "device-a1b2c3"), body: { content: { "application/json": { schema: PatchDeviceSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: DeviceSchema } }, description: "Updated device." },
    ...errorResponses({ 400: "Invalid name or area", 404: "No such device", 409: "Another robot already has this name" }),
  },
});
devicesRoutes.openapi(patchDeviceRoute, (c) => {
  const { id } = c.req.valid("param");
  const raw = c.req.valid("json");
  const existing = getDeviceById(id);
  if (!existing) return c.json({ error: "No such device" }, 404);
  const result = updateDevice(id, { name: raw.name, area: raw.area, dashboardUrl: raw.dashboard_url });
  if (!result.ok && result.reason === "robot_name_taken") return c.json({ error: `Another robot is already called ${result.existingName}. Pick a different name.` }, 409);
  if (!result.ok) return c.json({ error: "No such device" }, 404);
  const updated = result.device;
  return c.json({ id: updated.id, kind: updated.kind, name: updated.name, area: updated.area, ...(updated.dashboardUrl ? { dashboard_url: updated.dashboardUrl } : {}), lastSeenAt: updated.lastSeenAt, createdAt: updated.createdAt, capabilities: updated.capabilities, offlineScope: updated.offlineScope as Array<"media.offline" | "offline.records">, state: updated.kind === "robot" ? stateForViewer(getDeviceState(id), c.get("person")) : null }, 200);
});

// ROBOT-COMPANION-01: what the robot page needs to draw the Controls and Companion choices. Admin only. The list holds only the
// companions this robot's controls allow, so the page can show nothing else; the hub refuses the rest on write.
const robotCompanionRoute = createRoute({
  method: "get", path: "/{id}/companion", tags: ["Devices"],
  summary: "A robot's controls, its companion and the companions its controls allow",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParamSchema("id", "device-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({
      controls: z.enum(["child", "teen", "adult"]),
      companion_id: z.string(),
      guise: z.string().nullable(),
      companions: z.array(z.object({ id: z.string(), name: z.string(), type: z.enum(["child", "teen", "adult"]), audience: z.enum(["all", "teen", "adult"]), tagline: z.string().optional(), kind: z.enum(["synth", "person"]), person_id: z.string().optional(), person: z.string().optional() })),
      home_location_set: z.boolean(),
      speaking: z.object({ voice_id: z.string(), source: z.enum(["robot", "companion", "home"]), companion_name: z.string().optional() }),
    }) } }, description: "The robot's assignment, its allowed companions and the voice it speaks in (a voice id, or \"default\" for the built-in one)." },
    ...errorResponses({ 403: "Admin only", 404: "No such robot" }),
  },
});
devicesRoutes.openapi(robotCompanionRoute, (c) => {
  const device = getDeviceById(c.req.valid("param").id);
  if (!device || device.kind !== "robot") return c.json({ error: "No such robot" }, 404);
  const controls = robotControlsOf(device.id);
  const companion = robotCompanionOf(device.id);
  const guise = typeof getDeviceSettingValue(device.id, "robot.companion.guise") === "string" ? String(getDeviceSettingValue(device.id, "robot.companion.guise")) : "";
  const spoken = robotSpeaking(c.get("person"), device.id, controls);
  const speaking = { voice_id: spoken.voice_id, source: spoken.source, ...(spoken.source === "companion" && spoken.companion_id ? { companion_name: getHouseholdCompanion(spoken.companion_id)?.companion?.display_name ?? spoken.companion_id } : {}) };
  return c.json({
    controls,
    guise: getHouseholdCompanion(guise)?.companion?.display_name ?? null,
    speaking,
    companion_id: companion?.id ?? "",
    companions: [...companionsForControls(controls).map((persona) => ({ id: persona.id, name: persona.name, type: persona.floor, audience: persona.audience, kind: "synth" as const })), ...robotLinkChoices(c.get("person"), controls).map((persona) => ({ id: persona.id, name: persona.name, type: persona.floor, audience: persona.audience, kind: "person" as const, person_id: persona.person_id, person: persona.person }))],
    home_location_set: typeof getHouseholdSettingValue("household.home") === "string",
  }, 200);
});

const HubEndpointsSchema = z.array(z.object({
  id: z.string(), name: z.string(), url: z.string(), kind: z.enum(["lan", "overlay", "public"]),
  priority: z.number(), enabled: z.boolean(), source: z.enum(["detected", "managed"]), instanceId: z.string(), ports: z.record(z.string(), z.number()).optional(),
}));
const hubEndpointsRoute = createRoute({
  method: "get",
  path: "/me/hub-endpoints",
  tags: ["Devices"],
  summary: "The reachable hub addresses for this robot",
  middleware: [requireDeviceSession("robot")] as const,
  responses: {
    200: { content: { "application/json": { schema: HubEndpointsSchema } }, description: "Hub addresses the robot may use, each bound to this hub's stable instance id." },
    ...errorResponses({ 401: "Not signed in", 403: "Not a robot device session" }),
  },
});
devicesRoutes.openapi(hubEndpointsRoute, async (c) => {
  const device = resolveRequestDevice(c);
  if (device) recordRobotSocketAddress(c, device.id);
  const includeOverlay = getHouseholdSettingValue("robot.offlan.tailnet") === true;
  const instanceId = getHubInstanceId();
  const host = device ? getRobotHostRecord(device.id) : null;
  const endpoints = await listHubEndpoints();
  const rows = endpoints.filter((endpoint) => endpoint.kind !== "overlay" || includeOverlay || Object.keys(host?.ports ?? {}).length > 0);
  return c.json(rows.map((endpoint) => ({ ...endpoint, instanceId, ...(host ? { ports: host.ports } : {}) })), 200);
});

const RobotPeopleSchema = z.object({
  as_of: z.string(),
  people: z.array(z.object({ person_id: z.string(), age_band: z.enum(["adult", "teen", "child"]), follow_up: z.boolean() })),
});
const robotPeopleRoute = createRoute({
  method: "get",
  path: "/me/people",
  tags: ["Devices"],
  summary: "The age band and follow-up switch of each person this robot can recognise",
  middleware: [requireDeviceSession("robot")] as const,
  responses: {
    200: { content: { "application/json": { schema: RobotPeopleSchema } }, description: "A wholesale snapshot: a person missing from it is forgotten by the robot. No names; only people with a live, robot-eligible face print." },
    ...errorResponses({ 401: "Not signed in", 403: "Not a robot device session" }),
  },
});
devicesRoutes.openapi(robotPeopleRoute, (c) => c.json({ as_of: new Date().toISOString(), people: listRobotPeople() }, 200));

const RobotAssetsSchema = z.object({
  assets: z.array(z.object({
    id: z.string(), file: z.string(), sha256: z.string(), bytes: z.number(), licence: z.string(), kind: z.string(), available: z.boolean(),
  })),
});
const robotAssetsRoute = createRoute({
  method: "get",
  path: "/me/assets",
  tags: ["Devices"],
  summary: "The pinned asset manifest for this robot",
  middleware: [requireDeviceSession("robot")] as const,
  responses: {
    200: { content: { "application/json": { schema: RobotAssetsSchema } }, description: "Pinned assets the hub serves to robots." },
    ...errorResponses({ 401: "Not signed in", 403: "Not a robot device session" }),
  },
});
devicesRoutes.openapi(robotAssetsRoute, async (c) => {
  if (process.env.MAIPAI_TEST_ALLOW_MULTIPLE_HUBS !== "1" && process.env.NODE_ENV !== "test") void ensureRobotAssets();
  const deviceId = c.get("deviceId");
  const clipBundle = await robotClipAssetForDevice(deviceId);
  return c.json({
    assets: [...await Promise.all(ROBOT_ASSETS.map(async (asset) => ({
      id: asset.id, file: asset.file, sha256: asset.sha256, bytes: asset.bytes, licence: asset.licence, kind: asset.kind,
      available: await isRobotAssetAvailable(asset.id),
    }))), ...(clipBundle ? [clipBundle] : [])],
  }, 200);
});

const robotAssetBytesRoute = createRoute({
  method: "get",
  path: "/me/assets/{id}",
  tags: ["Devices"],
  summary: "Fetch one verified robot asset from the hub",
  middleware: [requireDeviceSession("robot")] as const,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: "Verified bytes; ETag is the pinned SHA-256." },
    ...errorResponses({ 401: "Not signed in", 403: "Not a robot device session", 404: "Unknown asset", 503: "Asset is not installed or failed integrity verification" }),
  },
});
devicesRoutes.openapi(robotAssetBytesRoute, async (c) => {
  const id = c.req.valid("param").id;
  if (id === "clip-bundle" || id.startsWith("clip:")) {
    const deviceId = c.get("deviceId");
    const bundle = await readRobotClipBundle(deviceId);
    if (id === "clip-bundle" && !bundle && robotClipBundleExists(deviceId)) {
      await readVerifiedRobotClipAsset(deviceId, id);
      return c.json({ error: "Robot clip manifest failed its integrity check" }, 503);
    }
    const knownClip = id === "clip-bundle" ? bundle !== null : bundle?.clips.some((clip) => id === `clip:${clip.id}`) === true;
    if (!knownClip) return c.json({ error: "Unknown robot asset" }, 404);
    const asset = await readVerifiedRobotClipAsset(deviceId, id);
    if (!asset) return c.json({ error: "Robot clip is not ready" }, 503);
    return new Response(asset.bytes, {
      status: 200,
      headers: { "Content-Type": asset.contentType, "Content-Length": String(asset.bytes.byteLength), ETag: `"${asset.sha256}"`, "Cache-Control": "private, max-age=31536000, immutable" },
    });
  }
  const asset = robotAssetById(id);
  if (!asset) return c.json({ error: "Unknown robot asset" }, 404);
  const bytes = await readVerifiedRobotAsset(asset);
  if (!bytes) return c.json({ error: "Robot asset is not ready" }, 503);
  return new Response(bytes, {
    status: 200,
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(asset.bytes), ETag: `"${asset.sha256}"`, "Cache-Control": "private, max-age=31536000, immutable" },
  });
});

const robotHandlingRoute = createRoute({
  method: "post", path: "/me/handling", tags: ["Devices"], summary: "Speak one line for the moment a robot is being handled",
  middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ event: z.enum(HANDLING_EVENTS) }) } } } },
  responses: {
    200: { description: "Recorded speech for that moment." },
    204: { description: "No line was ready in time; say nothing." },
    ...errorResponses({ 400: "Unknown handling event", 401: "Not signed in", 403: "Not a robot device session" }),
  },
});
devicesRoutes.openapi(robotHandlingRoute, async (c) => {
  const parsed = z.object({ event: z.enum(HANDLING_EVENTS) }).safeParse(c.req.valid("json"));
  if (!parsed.success) return c.json({ error: `Send an event of ${HANDLING_EVENTS.join(", ")}.` }, 400);
  const deviceId = c.get("deviceId");
  const line = await liveHandlingLine(deviceId, parsed.data.event, { voice: adultVoice(deviceId) });
  if (!line) return c.body(null, 204);
  return new Response(line.bytes, { status: 200, headers: { "Content-Type": line.contentType, "Content-Length": String(line.bytes.byteLength) } });
});

const sendCommandRoute = createRoute({
  method: "post",
  path: "/{id}/commands",
  tags: ["Devices"],
  summary: "Ask a paired robot to mute, unmute, chirp, dance, run its music test or read out an announcement",
  middleware: [requireAuth] as const,
  request: {
    params: idParamSchema("id", "device-a1b2c3"),
    body: { content: { "application/json": { schema: z.object({
      kind: z.enum(["mute", "unmute", "find_me", "dance", "music_test", "announce", "prefer_tailnet"]),
      seconds: z.number().int().min(1).max(30).optional(),
      minutes: z.number().int().min(0).max(120).optional().openapi({ description: "prefer_tailnet only: how long the robot prefers its tailnet path to the hub (0 turns it off)." }),
      fast: z.boolean().optional().openapi({ description: "music_test only: a shorter run, about 40 seconds." }),
      text: z.string().trim().min(1).max(400).optional().openapi({ description: "announce only: what the robot says." }),
      urgent: z.boolean().optional().openapi({ description: "announce only: the robot says it even when it would hold a normal one back." }),
    }) } } },
  },
  responses: {
    202: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Persisted for delivery to the robot." },
    ...errorResponses({ 400: "Not a robot", 401: "Not signed in", 403: "You cannot use this robot", 404: "No such device (or it is not yours to control)" }),
  },
});
devicesRoutes.openapi(sendCommandRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const device = getDeviceById(id);
  const { kind, seconds = 5, fast, text, urgent, minutes } = c.req.valid("json");
  // ROBOT-ADMIN-PLACE-01: a robot is the household's. Anyone but a child or guest may ask it to mute (the privacy-safe
  // direction); unmuting stays with the person who paired it and admins.
  const mayMuteAnyRobot = kind === "mute" && actor.role !== "child" && actor.role !== "guest";
  const companion = device?.kind === "robot" ? robotCompanionOf(device.id) : null;
  const mayFind = (kind === "find_me" || kind === "dance") && actor.role !== "guest" && !!companion && mayUseCompanion(actor, resolvePersona(companion.id));
  if ((kind === "find_me" || kind === "dance") && device?.kind === "robot" && !mayFind && device.personId !== actor.id && !isOwnerOrAdmin(actor)) return c.json({ error: "You cannot use this robot." }, 403);
  if (!device || (device.personId !== actor.id && !isOwnerOrAdmin(actor) && !(mayMuteAnyRobot && device.kind === "robot") && !mayFind)) {
    return c.json({ error: "No such device" }, 404);
  }
  if (device.kind !== "robot") return c.json({ error: "Not a robot" }, 400);
  // STACKCHAN-HOME-01: dance is open to whoever may use the robot's companion (like find_me, checked above); the music test and announcements are
  // for the robot's owner and admins, and a child or guest never speaks through a robot.
  const adultOwnerOrAdmin = actor.role !== "child" && actor.role !== "guest" && (device.personId === actor.id || isOwnerOrAdmin(actor));
  if ((kind === "music_test" || kind === "announce") && !adultOwnerOrAdmin) return c.json({ error: "Only an adult who owns this robot, or an admin, can do that." }, 403);
  if (kind === "announce" && !text) return c.json({ error: "Type what the robot should say, then send it." }, 400);
  // ANYWHERE-08: the tailnet test is an admin's, like the robot's Wi-Fi.
  if (kind === "prefer_tailnet" && !isOwnerOrAdmin(actor)) return c.json({ error: "Only an admin can test a robot's tailnet path." }, 403);
  const payload = kind === "find_me" ? { seconds } : kind === "music_test" ? (fast === undefined ? {} : { fast }) : kind === "announce" ? { text: text!, ...(urgent === undefined ? {} : { urgent }) } : kind === "prefer_tailnet" ? { minutes: minutes ?? 10 } : {};
  const command = issueDeviceCommand(device.id, kind, payload, kind === "announce" ? 60_000 : kind === "dance" || kind === "music_test" ? 120_000 : undefined);
  return c.json({ id: command.id }, 202);
});

const wifiLinkRefusal = "This password would cross a network that is not your home network or your tailnet, so it was not sent. Add networks while the robot is at home or connected through your tailnet.";
// Owner-approved 2026-11-14 (Jesse: "add a way I can edit the connections"): over the plain HOME link an admin may add a network after an explicit
// confirmation (confirm_lan). The password is still write-only. A path that is neither the home LAN nor the tailnet is always refused.
const wifiPlainConfirmRefusal = "This sends the password across your home network to the robot. Confirm that this is your own home network, then try again.";
const robotWifiRoute = createRoute({
  method: "post", path: "/{id}/wifi", tags: ["Devices"], summary: "Add, forget or switch to a saved Wi-Fi network on a robot",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "device-a1b2c3"), body: { content: { "application/json": { schema: z.object({
    action: z.enum(["add", "forget", "use"]), ssid: z.string().min(1).max(32), password: z.string().max(63).optional(), confirm_lan: z.boolean().optional(),
  }) } } } },
  responses: { 202: { content: { "application/json": { schema: z.object({ sent: z.literal(true) }) } }, description: "The requested Wi-Fi action was sent." }, ...errorResponses({ 400: "Invalid Wi-Fi request", 401: "Not signed in", 403: "Only an admin can change a robot's Wi-Fi.", 404: "No such robot or the network is not saved", 409: "The robot cannot safely accept this request or is offline" }) },
});
devicesRoutes.openapi(robotWifiRoute, (c) => {
  const actor = c.get("person");
  if (!isOwnerOrAdmin(actor)) return c.json({ error: "Only an admin can change a robot's Wi-Fi." }, 403);
  const { id } = c.req.valid("param");
  const device = getDeviceById(id);
  if (!device || device.kind !== "robot") return c.json({ error: "No such robot" }, 404);
  const { action, ssid, password, confirm_lan: confirmLan } = c.req.valid("json");
  const report = getRobotCheckin(id);
  if (action === "forget") {
    if (!report?.wifi_saved?.includes(ssid)) return c.json({ error: "That network is not saved on this robot." }, 404);
    issueDeviceCommand(device.id, "wifi_forget", { ssid }, 60_000);
    return c.json({ sent: true as const }, 202);
  }
  if (action === "use") {
    // ANYWHERE-08: "Use this network now" is an away test without carrying the robot out of range. The robot holds the choice in
    // memory only and goes back to its saved networks by itself when it cannot reach the hub in 3 minutes; the saved list is not changed.
    if (!report?.wifi_saved?.includes(ssid)) return c.json({ error: "That network is not saved on this robot." }, 404);
    if (!report.online) return c.json({ error: "The robot is offline, so it cannot switch networks now." }, 409);
    issueDeviceCommand(device.id, "wifi_use", { ssid }, 60_000);
    return c.json({ sent: true as const }, 202);
  }
  // Encrypted link (the tailnet): no confirmation needed. The home LAN link: the admin confirms once. Anything else: refused.
  if (report?.link_encrypted !== true) {
    if (report?.link_path !== "home" && report?.link_path !== "away") return c.json({ error: wifiLinkRefusal }, 409);
    if (confirmLan !== true) return c.json({ error: wifiPlainConfirmRefusal }, 409);
  }
  if ((report.wifi_saved?.length ?? 0) >= 10 && !report.wifi_saved?.includes(ssid)) return c.json({ error: "This robot already holds 10 Wi-Fi networks. Forget one first." }, 409);
  if (!report?.online) return c.json({ error: "The robot is offline, so it cannot take a network now." }, 409);
  if (password === undefined) return c.json({ error: "Add a password, then try again." }, 400);
  if (!sendEphemeralDeviceCommand(device.id, "wifi_add", { ssid, password }, 60_000)) return c.json({ error: "The robot is offline, so it cannot take a network now." }, 409);
  return c.json({ sent: true as const }, 202);
});

// MOTOR-REBOOT-CARD: the robot offers to reboot a latched motor (state frame `motors_reboot_offer`); an adult answers
// on the Devices card. Only a yes sends `motor_reboot`, and it names the motors the hub stored, never the browser's.
const motorRebootRoute = createRoute({
  method: "post",
  path: "/{id}/motor-reboot",
  tags: ["Devices"],
  summary: "Answer a robot's offer to reboot a latched motor (adults only)",
  middleware: [requireAuth] as const,
  request: {
    params: idParamSchema("id", "device-a1b2c3"),
    body: { content: { "application/json": { schema: z.object({ answer: z.enum(["yes", "no"]) }) } } },
  },
  responses: {
    202: { content: { "application/json": { schema: z.object({ id: z.string(), motors: z.array(z.string()) }) } }, description: "Yes: the reboot command is persisted for delivery to the robot." },
    204: { description: "No: nothing is sent and the offer is dismissed." },
    ...errorResponses({ 400: "Not a robot", 401: "Not signed in", 403: "Not an adult", 404: "No such device (or it is not yours to control)", 409: "No motor reboot is being offered" }),
  },
});
devicesRoutes.openapi(motorRebootRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const device = getDeviceById(id);
  if (!device || (device.personId !== actor.id && !isOwnerOrAdmin(actor))) {
    return c.json({ error: "No such device" }, 404);
  }
  if (device.kind !== "robot") return c.json({ error: "Not a robot" }, 400);
  if (speakerAgeBand(actor, new Date()) !== "adult") {
    return c.json({ error: "Only an adult can restart a robot's motor. Ask an adult to answer this." }, 403);
  }
  const motors = getPendingMotorRebootOffer(device.id);
  if (motors.length === 0) return c.json({ error: "No motor is waiting for a restart. The robot will ask again if it needs to." }, 409);
  if (c.req.valid("json").answer === "no") {
    markMotorRebootAnswered(device.id, motors);
    return c.body(null, 204);
  }
  const command = issueDeviceCommand(device.id, "motor_reboot", { motors });
  markMotorRebootAnswered(device.id, motors);
  return c.json({ id: command.id, motors }, 202);
});

// LIVE-VIEW-01: the hub's own live view of a robot. Start and stop are for an admitted adult only
// (lib/liveView.ts decides); the robot posts JPEG frames, the hub re-serves them to the one viewer.
const startLiveViewRoute = createRoute({
  method: "post",
  path: "/{id}/live-view",
  tags: ["Devices"],
  summary: "Open a live view of a paired robot's camera (admins and named adults only)",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "device-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ view_id: z.string(), stream: z.string() }) } }, description: "The view is starting; open `stream` to watch." },
    ...errorResponses({ 400: "Not a robot", 401: "Not signed in", 403: "Live view is off or this person may not watch", 404: "No such device (or it is not yours to control)" }),
  },
});
devicesRoutes.openapi(startLiveViewRoute, (c) => {
  const started = startLiveView(c.get("person"), c.req.valid("param").id);
  if (!started.ok) return respond(c, started);
  return c.json({ view_id: started.viewId, stream: `/api/devices/live-view/${started.viewId}` }, 200);
});

const watchLiveViewRoute = createRoute({
  method: "get",
  path: "/live-view/{viewId}",
  tags: ["Devices"],
  summary: "Watch a live view (multipart JPEG stream); closing the page stops the view",
  middleware: [requireAuth] as const,
  request: { params: z.object({ viewId: z.string() }) },
  responses: {
    200: { description: "A multipart/x-mixed-replace stream of JPEG frames." },
    ...errorResponses({ 401: "Not signed in", 403: "Live view is off or this person may not watch", 404: "No such view" }),
  },
});
devicesRoutes.openapi(watchLiveViewRoute, (c) => {
  const actor = c.get("person");
  const view = getLiveView(c.req.valid("param").viewId);
  if (!view || view.personId !== actor.id) return c.json({ error: "That live view is not open. Start it again from the robot's card." }, 404);
  const admitted = liveViewAdmits(actor);
  if (!admitted.ok) { stopLiveView(view.viewId); return refuseWith(c, admitted); }
  return new Response(liveViewStream(view), { status: 200, headers: { "Content-Type": LIVE_VIEW_CONTENT_TYPE, "Cache-Control": "no-store" } });
});

const stopLiveViewRoute = createRoute({
  method: "delete",
  path: "/live-view/{viewId}",
  tags: ["Devices"],
  summary: "Close a live view",
  middleware: [requireAuth] as const,
  request: { params: z.object({ viewId: z.string() }) },
  responses: {
    204: { description: "Closed." },
    ...errorResponses({ 401: "Not signed in", 404: "No such view" }),
  },
});
devicesRoutes.openapi(stopLiveViewRoute, (c) => {
  const view = getLiveView(c.req.valid("param").viewId);
  if (!view || view.personId !== c.get("person").id) return c.json({ error: "That live view is not open." }, 404);
  stopLiveView(view.viewId);
  return c.body(null, 204);
});

const streamFrameRoute = createRoute({
  method: "post",
  path: "/me/stream/{viewId}",
  tags: ["Devices"],
  summary: "The robot posts one JPEG frame of an open live view",
  middleware: [requireDeviceSession("robot")] as const,
  request: { params: z.object({ viewId: z.string() }) },
  responses: {
    204: { description: "Frame accepted." },
    ...errorResponses({ 400: "Not a JPEG, or too large", 401: "Not signed in", 403: "Not a robot device session", 404: "No open view for this robot" }),
  },
});
devicesRoutes.openapi(streamFrameRoute, async (c) => {
  const outcome = pushLiveFrame(c.get("deviceId"), c.req.valid("param").viewId, new Uint8Array(await c.req.arrayBuffer()));
  if (outcome === "unknown_view") return c.json({ error: "No live view is open for this robot. Stop streaming." }, 404);
  if (outcome === "bad_frame") return c.json({ error: "A live view frame must be a JPEG under 512 KB." }, 400);
  return c.body(null, 204);
});

// ROBOT-VISION-01: the robot's one camera picture for its short-lived scene description. The picture is described once by the local
// chat model and dropped; nothing is stored or returned (lib/robotVision.ts, docs/design/robot-vision-2026-10-21.md).
const visionFrameRoute = createRoute({
  method: "post",
  path: "/me/vision",
  tags: ["Devices"],
  summary: "The robot posts one JPEG camera picture for a scene, ask, or find",
  middleware: [requireDeviceSession("robot")] as const,
  request: {
    query: z.object({
      purpose: z.enum(["scene", "ask", "speaking", "shared_look", "find"]).default("scene"),
      mind: z.enum(["1", "0"]).optional(),
      aim_id: z.string().optional(),
      blocked: z.enum(["held", "lying"]).optional(),
      // The robot sends flags as 1 or 0 (bot-host Pose.query); true and false are accepted too.
      clamped: z.enum(["1", "0", "true", "false"]).optional(),
      yaw: z.coerce.number().optional(),
      pitch: z.coerce.number().optional(),
      body_yaw: z.coerce.number().optional(),
      settled: z.enum(["1", "0", "true", "false"]).optional(),
      bearing_deg: z.coerce.number().optional(),
      people: z.coerce.number().int().min(0).max(20).optional(),
      light: z.enum(["dark", "dim", "bright"]).optional(),
    }),
  },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), expires_in_s: z.number(), person: z.boolean(), seen: z.object({ objects: z.array(z.object({ label: z.string(), count: z.number(), uncertain: z.boolean(), box: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional() })).max(30), names: z.array(z.string()), unknown: z.number(), room: z.string().nullable() }).optional() }) } }, description: "The picture was accepted and dropped. A find picture is delivered only to its matching waiter. When mind=1 and a scene is accepted, the reply also contains live Mind-page observations." },
    ...errorResponses({ 400: "Not a picture", 401: "Not signed in", 403: "Robot vision is off for this robot", 413: "Too large", 415: "Not a JPEG", 429: "Too fast", 503: "The chat model is not reading pictures" }),
  },
});
devicesRoutes.openapi(visionFrameRoute, async (c) => {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_FRAME_BYTES) return c.json({ error: "A camera picture must be under 512 KB. Send a smaller one." }, 413);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const query = c.req.valid("query");
  const deviceId = c.get("deviceId");
  const mode = robotVisionMode(deviceId);
  if (query.purpose === "find") {
    if (mode === "none") return c.json({ error: "This robot's camera is turned off in Settings, so Home does not take pictures from it. Turn on Robot vision for this robot to use it.", code: "vision_off" }, 403);
    if (!query.aim_id) return c.json({ error: "A find picture needs the aim_id from the command that requested it." }, 400);
    if (bytes.byteLength > MAX_FRAME_BYTES) return c.json({ error: "A camera picture must be under 512 KB. Send a smaller one.", code: "too_large" }, 413);
    if (query.blocked) {
      if (bytes.byteLength) return c.json({ error: "A blocked find answer must not include a picture." }, 400);
      deliver(deviceId, query.aim_id, { blocked: query.blocked });
      return c.json({ ok: true as const, expires_in_s: 0, person: false }, 200);
    }
    if (!isJpeg(bytes)) return c.json({ error: "A camera picture must be a JPEG.", code: "not_jpeg" }, 415);
    if (query.yaw === undefined || query.pitch === undefined || query.body_yaw === undefined || query.settled === undefined) return c.json({ error: "A find picture needs the reached yaw, pitch, body_yaw and settled pose." }, 400);
    const pose = { yaw_deg: query.yaw, pitch_deg: query.pitch, body_yaw_deg: query.body_yaw, settled: query.settled === "1" || query.settled === "true" };
    deliver(deviceId, query.aim_id, { jpeg: bytes, pose, ...(query.light ? { light: query.light } : {}) });
    if (findCaptureArmed()) {
      try {
        const form = new FormData(); form.append("image", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "frame.jpg"); form.append("source", `source-robot-${deviceId}`); form.append("vocabulary", "all");
        void getStackClient().look(form, { signal: AbortSignal.timeout(1000) }).then((looked) => {
          const person = !!(looked && typeof looked === "object" && "objects" in looked && Array.isArray(looked.objects) && looked.objects.some((o) => o && typeof o === "object" && (o as { label?: string }).label === "person"));
          captureFindFrame({ jpeg: bytes, pose, person });
        }).catch(() => captureFindFrame({ jpeg: bytes, pose, person: true }));
      } catch { captureFindFrame({ jpeg: bytes, pose, person: true }); }
    }
    return c.json({ ok: true as const, expires_in_s: 0, person: false }, 200);
  }
  // HUM-85: with the camera off nothing about what was looked at is kept, so it goes at once.
  if (mode === "none") clearSharedLook(deviceId);
  let purpose: "scene" | "ask" | "speaking" | "shared_look" = query.purpose;
  // HUM-85: a shared look carries the head angle of where the person was looking. The picture is then described exactly like a scene
  // picture, and only the direction and the commonest thing that is not a person are kept in this process's memory for a minute.
  if (purpose === "shared_look") {
    const bearing = query.bearing_deg;
    if (bearing === undefined || !Number.isFinite(bearing) || bearing < -180 || bearing > 180) {
      return c.json({ error: "A shared_look picture needs bearing_deg, a number from -180 to 180 (positive is to the robot's left). Send the bearing of where the person was looking.", code: "bad_bearing" }, 400);
    }
    if (mode !== "continual") {
      return c.json({ error: "This robot looks only when someone asks it to. A shared_look picture is sent only while the camera setting is continual.", code: "vision_on_demand" }, 403);
    }
    noteSharedLook(deviceId, bearing, Date.now());
    purpose = "scene";
  }
  // PERCEPT-17: a robot's picture enters through the same intake as a camera's and a chat upload's.
  if (bytes.length > 0) takeIn(robotSource(deviceId), { media: "picture", at: new Date().toISOString(), bytes });
  if (purpose === "speaking") {
    const refused = await acceptSpeakingFrame(deviceId, bytes);
    if (refused) return c.json({ error: refused.error, code: refused.code }, refused.status);
    return c.json({ ok: true as const, expires_in_s: 0, person: true }, 200);
  }
  const outcome = await acceptFrame({ deviceId, bytes, people: query.people ?? null, brightness: query.light ?? "unknown", purpose, sharedLook: query.purpose === "shared_look" });
  if (!outcome.ok) {
    if (query.purpose === "shared_look") console.info(`[robot-vision] shared look: refused (${outcome.code}); the direction is kept, the thing looked at is not named`);
    return c.json({ error: outcome.error, code: outcome.code }, outcome.status);
  }
  if (query.yaw !== undefined && query.pitch !== undefined) {
    void noteOrdinaryPicture(deviceId, bytes, { yaw_deg: query.yaw, pitch_deg: query.pitch, body_yaw_deg: query.body_yaw ?? 0, settled: query.settled === "1" || query.settled === "true" });
  }
  // HUM-86: a count and a direction only, never a label, a description or the picture.
  if (query.purpose === "shared_look") console.info(`[robot-vision] shared look: learned what was looked at (direction kept${sharedLookLine(deviceId) ? "" : ", nothing to say"}, picture dropped)`);
  // Whether anyone is in view: the Look's own object list or the robot's own face count, either one saying yes.
  const person = (outcome.scene.look?.objects.some((object) => object.label === "person") ?? false) || (outcome.scene.people ?? 0) > 0;
  // Absent only when the robot's own count and the look both say nobody; a picture with no count says nothing either way.
  if (person || query.people === 0) notePresence(deviceId, person);
  const base = { ok: true as const, expires_in_s: Math.round((outcome.scene.expiresAt - outcome.scene.at) / 1000), person };
  if (query.mind !== "1") return c.json(base, 200);
  const place = currentPlace(deviceId);
  const faces = tellableFaces(deviceId, outcome.scene);
  const seen = {
    // Only what was in this picture: the scene also remembers older objects, whose boxes would be drawn in the wrong place.
    objects: (outcome.scene.look?.objects ?? []).filter((object) => object.lastSeen === outcome.scene.at).slice(0, 30).map(({ label, count, uncertain, box }) => ({ label, count, uncertain, ...(box ? { box } : {}) })),
    names: faces.names.map((entry) => entry.name),
    unknown: faces.unknown,
    room: place?.name ?? null,
  };
  return c.json({ ...base, seen }, 200);
});

// The Stack's reply, and nothing else it may add.
const handsReply = z.object({ hands: z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])).length(21), score: z.number() })).max(2) });

// HUM-95: an explicitly enabled robot may ask Home's local Stack for hand landmarks from one transient JPEG.
const handsRoute = createRoute({
  method: "post",
  path: "/me/hands",
  tags: ["Devices"],
  summary: "Get hand landmarks from one robot camera picture",
  middleware: [requireDeviceSession("robot", "camera")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Hand landmarks and handedness. The picture is dropped." },
    ...errorResponses({ 401: "Not signed in", 403: "Hand gestures, camera, or ambient gates are off", 413: "Too large", 415: "Not a JPEG", 503: "The hand landmark model is not installed or unavailable" }),
  },
});
devicesRoutes.openapi(handsRoute, async (c) => {
  const deviceId = c.get("deviceId");
  const actor = c.get("person");
  const deviceMode = getDeviceSettingValue(deviceId, DEVICE_AMBIENT_KEY);
  if (getDeviceSettingValue(deviceId, "robot.hand_gestures") !== true || robotVisionMode(deviceId) === "none"
    || !ambientAllowedFor(deviceId, actor, { householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY), deviceMode, deviceKind: "robot" })) {
    return c.json({ error: "Hand landmarks are off for this robot." }, 403);
  }
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_FRAME_BYTES) return c.json({ error: "A camera picture must be under 512 KB. Send a smaller one." }, 413);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > MAX_FRAME_BYTES) return c.json({ error: "A camera picture must be under 512 KB. Send a smaller one." }, 413);
  if (!/^image\/jpeg(?:;|$)/i.test(c.req.header("content-type") ?? "")) return c.json({ error: "Send one JPEG picture." }, 415);
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return c.json({ error: "Send one JPEG picture." }, 415);
  const form = new FormData();
  form.set("image", new Blob([bytes], { type: "image/jpeg" }), "frame.jpg");
  try {
    const reply = handsReply.safeParse(await getStackClient().handLandmarks(form));
    if (!reply.success) return c.json({ error: "The hand landmark model returned an invalid result. Update the engine and try again.", code: "unavailable" }, 503);
    return c.json(reply.data, 200);
  } catch (error) {
    if (error instanceof StackError && (error.status === 404 || error.state === "notInstalled")) {
      return c.json({ error: "The hand landmark model is not installed.", code: "not_installed" }, 503);
    }
    return c.json({ error: "Hand landmarks are unavailable. Try again in a moment.", code: "unavailable" }, 503);
  }
});

// HUM-97 stage 2 (rules I1, A1): while media plays, a robot an admin set to follow reactions sends short speech clips. It asks first,
// so no audio leaves the robot while the setting is off.
const mediaListenRoute = createRoute({
  method: "get",
  path: "/me/media-words",
  tags: ["Devices"],
  summary: "Whether this robot should send speech right now",
  middleware: [requireDeviceSession("robot")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ listen: z.boolean() }) } }, description: "listen is true while the setting and the listening gates are on. A clip becomes text only when the hub hears a television or music in it." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
devicesRoutes.openapi(mediaListenRoute, (c) => {
  const deviceId = c.get("deviceId");
  return c.json({ listen: reactionFollowingOn(deviceId) }, 200);
});
const mediaWordsRoute = createRoute({
  method: "post",
  path: "/me/media-words",
  tags: ["Devices"],
  summary: "The robot posts up to 4 seconds of speech heard while media plays",
  middleware: [requireDeviceSession("robot"), bodyLimit({ maxSize: MAX_REACTION_CLIP_BYTES, onError: (c) => c.json({ error: "A clip must be 4 seconds or shorter." }, 413) })] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "The words were kept in memory for a minute; the audio is gone." },
    ...errorResponses({ 401: "Not signed in", 403: "Following reactions is off for this robot", 409: "No media is playing", 413: "Too long" }),
  },
});
devicesRoutes.openapi(mediaWordsRoute, async (c) => {
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const outcome = await takeReactionClip(c.get("deviceId"), bytes);
  if (outcome === "off") return c.json({ error: "Following reactions is off for this robot. Stop sending.", code: "off" }, 403);
  if (outcome === "no_media") return c.json({ error: "No television or video is playing. Stop sending.", code: "no_media" }, 409);
  return c.json({ ok: true as const }, 200);
});

// PLACE-03: a survey of the spot the robot was set down on (lib/placeSurvey.ts, RULES.md Place memory). One JPEG per head angle is
// fingerprinted and dropped; finishing matches the survey against the known places and answers with the place's name and counts only.
const MAX_SURVEY_FRAME_BYTES = 1024 * 1024;
const surveyIdParam = z.object({ surveyId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/) });
const surveyFrameRoute = createRoute({
  method: "post",
  path: "/me/survey/{surveyId}/frame",
  tags: ["Devices"],
  summary: "The robot posts one JPEG of a survey, with the head angle it was taken at",
  middleware: [requireDeviceSession("robot")] as const,
  request: {
    params: surveyIdParam,
    query: z.object({ yaw: z.coerce.number().min(-180).max(180), pitch: z.coerce.number().min(-90).max(90), light: z.enum(["dark", "dim", "bright"]).default("bright") }),
  },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), frames: z.number(), recognized: z.boolean() }) } }, description: "The picture was fingerprinted and dropped. recognized: Home already knows this room, so the robot can stop looking." },
    ...errorResponses({ 400: "Too many pictures in this survey", 401: "Not signed in", 403: "Robot vision is off for this robot", 413: "Too large", 415: "Not a JPEG", 503: "The Stack cannot fingerprint right now" }),
  },
});
devicesRoutes.openapi(surveyFrameRoute, async (c) => {
  if (robotVisionMode(c.get("deviceId")) === "none") return c.json({ error: "Robot vision is off for this robot, so it does not survey. An admin can turn it on in the robot's settings." }, 403);
  if (Number(c.req.header("content-length") ?? "0") > MAX_SURVEY_FRAME_BYTES) return c.json({ error: "A survey picture must be under 1 MB. Send a smaller one." }, 413);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength > MAX_SURVEY_FRAME_BYTES) return c.json({ error: "A survey picture must be under 1 MB. Send a smaller one." }, 413);
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return c.json({ error: "A survey picture must be a JPEG. Send the camera's JPEG." }, 415);
  const query = c.req.valid("query");
  const outcome = await acceptSurveyFrame({ deviceId: c.get("deviceId"), surveyId: c.req.valid("param").surveyId, jpeg: bytes, yawDeg: query.yaw, pitchDeg: query.pitch, light: query.light });
  if (!outcome.ok) return c.json({ error: outcome.error, code: outcome.code }, outcome.code === "stack_unavailable" ? 503 : 400);
  return c.json({ ok: true as const, frames: outcome.frames, recognized: outcome.recognized }, 200);
});

const surveyFinishRoute = createRoute({
  method: "post",
  path: "/me/survey/{surveyId}/finish",
  tags: ["Devices"],
  summary: "The robot finishes a survey; Home matches it against the known places",
  middleware: [requireDeviceSession("robot")] as const,
  request: { params: surveyIdParam },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ ok: z.literal(true), verdict: z.enum(["known", "new", "unsure"]), place_id: z.string().nullable(), place_name: z.string().nullable(), seen_again: z.number(), added: z.number(), dropped: z.number(), say: z.null().or(z.object({ text: z.string(), audio_wav_b64: z.string().nullable(), ask: z.boolean() })) }) } },
      description: "known: this is a place Home knows. new: a place was made. unsure: it looks like place_name but not clearly; nothing was changed. say: always null; a survey is silent.",
    },
    ...errorResponses({ 400: "The survey has no pictures", 401: "Not signed in", 403: "Robot vision is off for this robot" }),
  },
});
devicesRoutes.openapi(surveyFinishRoute, async (c) => {
  if (robotVisionMode(c.get("deviceId")) === "none") return c.json({ error: "Robot vision is off for this robot, so it does not survey. An admin can turn it on in the robot's settings." }, 403);
  const outcome = await finishSurvey({ deviceId: c.get("deviceId"), surveyId: c.req.valid("param").surveyId, now: new Date().toISOString() });
  if (!outcome.ok) return c.json({ error: outcome.error, code: outcome.code }, 400);
  const { ok: _ok, repeated: _repeated, ...rest } = outcome;
  // PLACE-04: a survey is silent. `say` stays in the answer as null, so a robot that still reads it has nothing to play.
  return c.json({ ok: true as const, ...rest, say: null }, 200);
});

// ATTENTIVE-01: listening without a wake word. The robot posts what it senses for one utterance and is told whether it may answer;
// `spoke` after it finishes talking starts the follow-up window and the pause. Nothing is stored (lib/attentiveListening.ts).
const attentionRoute = createRoute({
  method: "post",
  path: "/me/attention",
  tags: ["Devices"],
  summary: "A robot listening without a wake word asks whether it may answer",
  middleware: [requireDeviceSession("robot")] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            facing: z.enum(["toward", "away", "unknown"]),
            distance_m: z.number().min(0).max(50).nullish(),
            face_count: z.number().int().min(0).max(20),
            speaker_person_id: z.string().max(80).nullish(),
            side_talk: z.boolean().optional(),
            media_audio: z.boolean().optional(),
            robot_speaking: z.boolean().optional(),
            spoke: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ speak: z.boolean(), reason: z.enum(["off", "robot_speaking", "in_call", "quiet_hours", "media", "not_allowed", "side_talk", "cooling_down", "not_addressed", "addressed", "follow_up", "rate_limit"]) }) } },
      description: "Whether the robot may answer this utterance, and the plain reason.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
devicesRoutes.openapi(attentionRoute, async (c) => {
  const deviceId = c.get("deviceId");
  const body = c.req.valid("json");
  if (body.spoke) noteRobotSpoke(deviceId, body.speaker_person_id ?? null);
  dispatchRobotNoticesInBackground();
  return c.json(attentionFor(deviceId, { ...body, speaker_person_id: body.speaker_person_id ?? null }), 200);
});


/** The declared sources a robot itself may report (rule N1). A new one is added here with its own notification type and ruling. */
const ROBOT_NOTICE_KINDS: ReadonlySet<string> = new Set(["battery_low"]);
const noticeFactsSchema = z.record(z.string().max(80), z.union([z.string().max(120), z.number().finite(), z.boolean()])).refine((facts) => Object.keys(facts).length <= 10);
const noticesRoute = createRoute({
  method: "post", path: "/me/notices", tags: ["Devices"], summary: "Report a robot body notice", middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ kind: z.string().regex(/^[a-z0-9_]{1,40}$/), severity: z.enum(["normal", "urgent"]), facts: noticeFactsSchema, dedupe_key: z.string().min(1).max(80), expires_in_s: z.number().int().min(30).max(86400) }) } } } },
  responses: { 201: { description: "Notice accepted" }, ...errorResponses({ 400: "Invalid notice" }) },
});
devicesRoutes.openapi(noticesRoute, (c) => {
  const body = c.req.valid("json");
  if (!ROBOT_NOTICE_KINDS.has(body.kind)) return c.json({ error: "Home does not know this kind of notice. Send battery_low, the one a robot may report today." }, 400);
  const deviceId = c.get("deviceId");
  const row = raiseNotice({ deviceId, kind: body.kind, severity: body.severity, facts: body.facts, dedupeKey: body.dedupe_key, aboutSelf: true, typeId: "robot.battery_low", expiresInMs: body.expires_in_s * 1000, fallbackInMs: (body.severity === "urgent" ? 120_000 : 300_000), now: new Date() });
  dispatchRobotNoticesInBackground();
  return c.json({ id: row?.id }, 201);
});
const resolveNoticeRoute = createRoute({
  method: "post", path: "/me/notices/resolve", tags: ["Devices"], summary: "Resolve a robot notice", middleware: [requireDeviceSession("robot")] as const,
  request: { body: { content: { "application/json": { schema: z.object({ dedupe_key: z.string().min(1).max(80) }) } } } },
  responses: { 200: { description: "Notice resolved" }, ...errorResponses({ 400: "Invalid notice" }) },
});
devicesRoutes.openapi(resolveNoticeRoute, (c) => c.json({ resolved: resolveNotice(c.get("deviceId"), c.req.valid("json").dedupe_key) }, 200));

const deleteRoute = createRoute({
  method: "delete",
  path: "/{id}",
  tags: ["Devices"],
  summary: "Revoke a device - deletes it and every token pointing at it",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "device-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked." },
    ...errorResponses({ 404: "No such device (or it isn't mine)" }),
  },
});
devicesRoutes.openapi(deleteRoute, async (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const current = getDeviceById(id);
  // ROBOT-ADMIN-PLACE-01: a robot belongs to the household, so any admin may forget it, not only the admin who paired it.
  const adminForgetsRobot = current?.kind === "robot" && isOwnerOrAdmin(actor);
  if (!current || (current.personId !== actor.id && !adminForgetsRobot)) return c.json({ error: "No such device" }, 404);
  if (current.kind === "robot") await forgetRobotHost(id);
  if (!deleteDevice(id, current.personId)) return c.json({ error: "No such device" }, 404);
  forgetRobotSocketAddress(id);
  closeDeviceCommandChannel(id);
  return c.json({ success: true as const }, 200);
});

// ROBOT-DEVICE-01: "Add a robot" finds a unit on the LAN before an admin
// types anything (bot/docs/dev/design-reachy-mini-2026-09-27.md section
// 9). Admin-only, same tier as the other hardware-facing routes in
// routes/host.ts: discovering and pairing new hardware is a household
// admin action, not something every signed-in person can trigger.
const DiscoveredRobotSchema = z.object({
  name: z.string(),
  host: z.string(),
  port: z.number(),
  addresses: z.array(z.string()),
  model: z.string().nullable(),
  daemonVersion: z.string().nullable(),
  unitId: z.string().nullable(),
});

const discoverRoute = createRoute({
  method: "get",
  path: "/discover-robots",
  tags: ["Devices"],
  summary: "Browse the LAN for a robot to pair",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: {
      content: { "application/json": { schema: z.array(DiscoveredRobotSchema) } },
      description: "Every robot that answered within the browse window. Empty if none did.",
    },
  },
});
devicesRoutes.openapi(discoverRoute, async (c) => {
  const robots = await discoverRobots();
  return c.json(robots, 200);
});

// ROBOT-DEVICE-01: "the add flow refuses to finish while the unit's
// published default SSH password stands and rotates it into the
// credentials center." A separate step from pairing itself (pairing
// mints the device token through Quick Connect's own /approve, unchanged)
// since this needs the admin to supply the vendor's own default password,
// which this hub never stores or guesses.
const rotatePasswordRoute = createRoute({
  method: "post",
  path: "/{id}/rotate-robot-password",
  tags: ["Devices"],
  summary: "Rotate a paired robot's SSH password off the vendor's published default",
  middleware: [requireRole("owner", "admin")] as const,
  request: {
    params: idParamSchema("id", "device-a1b2c3"),
    body: {
      content: {
        "application/json": {
          schema: z.object({
            host: z.string().min(1).openapi({ description: "The robot's LAN address or mDNS host." }),
            port: z.number().int().positive().default(22),
            sshUsername: z.string().min(1).default(ROBOT_BODIES[0]!.ssh_user),
            currentPassword: z
              .string()
              .min(1)
              .optional()
              .openapi({ description: "The vendor's own published default - never stored. Optional when this robot's SSH host key has a rotated password on file." }),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ success: z.literal(true), rotatedAt: z.string(), newPassword: z.string().openapi({ description: "The password this hub just generated. Returned this once, never logged, never in a later read; the admin saves it now or reveals it later with their own passcode." }) }) } },
      description: "Rotated - the new password is stored encrypted and returned in this response only. Sent with Cache-Control: no-store.",
    },
    ...errorResponses({
      404: "No such device",
      400: "Not a robot, or the robot refused the connection or the password change",
    }),
  },
});
devicesRoutes.openapi(rotatePasswordRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { host, port, sshUsername, currentPassword } = c.req.valid("json");

  const device = getDeviceById(id);
  if (!device) return c.json({ error: "No such device" }, 404);
  if (device.kind !== "robot") return c.json({ error: "Not a robot" }, 400);

  // A code review (2026-09-27) found re-pairing a revoked-and-rediscovered
  // robot could never complete: its previously rotated password lived
  // only under the old, deleted device row, so a fresh pairing's own
  // rotation demanded a vendor default that no longer opened the unit.
  // Candidates are tried in order, stopping at the first that connects -
  // but a code review (2026-09-28) found the original ordering (stored
  // credentials first, admin-supplied last) sends live SSH auth attempts
  // with stale passwords ahead of one the admin explicitly typed, a real
  // lockout risk if the robot's own SSH daemon rate-limits or bans after
  // a few failures (a DHCP-reused host, a factory reset). Typing a
  // password is a deliberate signal - it goes first. Stored credentials
  // exist only to let "Rotate again" and a same-unit re-pair need no
  // typing at all, so they're the fallback, never a guess ahead of one.
  let newPassword: string | undefined;
  let sshHostKey = "";
  let refused = "";
  if (currentPassword) {
    try {
      ({ newPassword } = await rotateRobotPassword({ host, port, username: sshUsername, currentPassword, onHostKey: (fingerprint) => { sshHostKey = fingerprint; return true; } }));
    } catch (err) {
      // A typed password is first; a matching saved credential may still open this same keyed unit.
      if (err instanceof RobotPasswordRotationError) refused = err.message;
    }
  }
  if (!newPassword) {
    if (!sshHostKey) sshHostKey = await readRobotHostKey({ host, port, username: sshUsername }).catch(() => "");
    if (sshHostKey) {
      for (const saved of getRobotCredentialsForHostKey(sshHostKey)) {
        try {
          ({ newPassword } = await rotateRobotPassword({ host, port, username: sshUsername, currentPassword: saved.password, onHostKey: (fingerprint) => fingerprint === sshHostKey }));
          break;
        } catch { /* try the next credential for this verified host key */ }
      }
    }
  }
  if (refused && !newPassword) return c.json({ error: `Home signed in to the robot but could not change its password (${refused}). Check that the robot's user may use sudo, then try again.` }, 400);
  if (!newPassword || !sshHostKey) return c.json({ error: "Home could not sign in to the robot. Reset it to its vendor default password, then try again with that password." }, 400);

  try {
    storeRobotCredential(device.id, host, sshUsername, newPassword!, sshHostKey!);
  } catch (err) {
    // The robot's password already changed at this point - only the write
    // to our own store failed. Never log the password itself; the admin
    // needs to know the vendor default no longer works, not what to type.
    console.error(`[devices] robot ${device.id} password rotated on-device but could not be stored:`, err);
    return c.json({ error: "The robot's password was changed, but it could not be saved. Reset the robot to its vendor default and try again." }, 400);
  }

  c.header("Cache-Control", "no-store");
  return c.json({ success: true as const, rotatedAt: new Date().toISOString(), newPassword: newPassword! }, 200);
});

// Show the saved robot password again. Role gate: owner or admin (the same gate as rotating it);
// every other role is refused before any check. The admin proves their own passcode on every call
// (nothing is remembered between calls), a per-person bucket limits how often this can be asked,
// and the audit row carries the device and the actor's role only, never the password.
const REVEAL_RATE = { capacity: 5, refillPerSecond: 1 / 60 };
const revealPasswordRoute = createRoute({
  method: "post",
  path: "/{id}/reveal-robot-password",
  tags: ["Devices"],
  summary: "Show a paired robot's saved SSH password (owner or admin, passcode re-entered each time)",
  middleware: [requireRole("owner", "admin")] as const,
  request: {
    params: idParamSchema("id", "device-a1b2c3"),
    body: { content: { "application/json": { schema: z.object({ secret: z.string().min(1).max(200).openapi({ description: "The signed-in admin's own PIN or password." }) }) } } },
  },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ sshUsername: z.string(), password: z.string().openapi({ description: "Sent only on this response, with Cache-Control: no-store." }), rotatedAt: z.string() }) } },
      description: "The saved password, shown once for this request.",
    },
    ...errorResponses({ 400: "Not a robot, or no passcode is set", 401: "Wrong passcode", 404: "No such device, or no saved password", 429: "Too many attempts" }),
  },
});
devicesRoutes.openapi(revealPasswordRoute, async (c) => {
  c.header("Cache-Control", "no-store");
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const { secret } = c.req.valid("json");
  const device = getDeviceById(id);
  if (!device) return c.json({ error: "No such device" }, 404);
  if (device.kind !== "robot") return c.json({ error: "Not a robot" }, 400);
  if (!tryConsume(`robot-password-reveal:${actor.id}`, REVEAL_RATE)) return c.json({ error: "Too many attempts", retryAfter: 60 }, 429);
  const ip = getClientIp(c);
  const throttled = throttleCheck(ip);
  if (throttled.blocked) return c.json({ error: "Too many attempts", retryAfter: throttled.retryAfter }, 429);
  const record = db.select().from(personCredentials).where(eq(personCredentials.personId, actor.id)).get();
  if (!record || record.secretHash === null) return c.json({ error: "Set a passcode in Account first, then try again." }, 400);
  const lockout = currentLockout(actor.id);
  const verified = await verifyAgainstRecord(ip, actor.id, { secretHash: record.secretHash, lockedUntil: lockout?.lockedUntil ?? null }, secret, "Invalid PIN or password");
  if (!verified.ok) return c.json(verified.body, verified.status);
  clearFailedAttempts(actor.id);
  const saved = getRobotCredential(device.id);
  const hostKey = saved?.sshHostKey;
  const current = hostKey ? getRobotCredentialForHostKey(hostKey) : saved;
  if (!current) return c.json({ error: "No password is saved for this robot. Rotate it first." }, 404);
  db.insert(robotPasswordReveals).values({ id: `rpr-${randomSuffix(8)}`, deviceId: device.id, actorRole: actor.role, at: new Date().toISOString() }).run();
  return c.json({ sshUsername: current.sshUsername, password: current.password, rotatedAt: current.rotatedAt }, 200);
});

// Lets the pairing UI show "still using the vendor default" vs "rotated"
// without ever exposing the stored password itself.
const rotationStatusRoute = createRoute({
  method: "get",
  path: "/{id}/robot-password-status",
  tags: ["Devices"],
  summary: "Whether a paired robot's SSH password has been rotated off the vendor default",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParamSchema("id", "device-a1b2c3") },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ rotated: z.boolean() }) } },
      description: "true once rotate-robot-password has succeeded for this device.",
    },
    ...errorResponses({ 404: "No such device", 400: "Not a robot" }),
  },
});
devicesRoutes.openapi(rotationStatusRoute, (c) => {
  const { id } = c.req.valid("param");
  const device = getDeviceById(id);
  if (!device) return c.json({ error: "No such device" }, 404);
  if (device.kind !== "robot") return c.json({ error: "Not a robot" }, 400);
  return c.json({ rotated: hasRotatedRobotCredential(device.id) }, 200);
});

const offlineScopeRoute = createRoute({
  method: "patch", path: "/{id}/offline-scope", tags: ["Devices"], summary: "Set a device's default-deny offline permissions (owner or admin)",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ offline_scope: z.array(z.enum(["media.offline", "offline.records"])).max(2) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Permission saved. New byte requests use it immediately." }, ...errorResponses({ 400: "A robot, TV or pod cannot keep media", 401: "Sign in", 403: "Use your own browser, and ask a grown-up if you are a child or teen", 404: "Device missing or owned by someone else" }) },
});
devicesRoutes.openapi(offlineScopeRoute, (c) => {
  const session = getCookie(c, "session");
  if (!session || !resolveHumanSession(session)) return c.json({ error: "A paired device cannot change offline permissions. Sign in on your own browser to change them." }, 403);
  const actor = c.get("person");
  const device = getDeviceById(c.req.valid("param").id);
  if (!device || (device.personId !== actor.id && !isOwnerOrAdmin(actor))) return c.json({ error: "This device is not yours to change. Choose your own device or ask an admin." }, 404);
  // A child's or teen's keep permission is a guardian's to give: they cannot grant it to themselves.
  if (!isOwnerOrAdmin(actor) && mediaBandOf(actor) !== "adult") return c.json({ error: "An owner or admin sets this." }, 403);
  const requested = c.req.valid("json").offline_scope;
  if (requested.length > 0 && !mayHoldMediaOffline(device)) return c.json({ error: "A shared device such as a robot, TV or pod cannot keep copies. Use a phone, computer or browser." }, 400);
  setDeviceOfflineScope(device.id, requested);
  return c.json({ success: true as const }, 200);
});
