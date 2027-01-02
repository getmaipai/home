// Mirrors spec/schemas/device.schema.json (session-f-platform-and-trust.md
// step 6): a physical device the household has paired, created the
// moment a device token is minted for it (lib/deviceTokens.ts). Not a
// device management feature on its own - just the record shape Wave 3's
// link will pair a robot into, laid now because device tokens and Quick
// Connect both need somewhere to hang a name/kind/area.
import { and, eq, ne } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { devices, deviceTokens, sessions } from "@/db/schema";
import { parseDashboardUrl } from "@/lib/dashboardUrl";
import { newDeviceId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { deleteReceivedBackupsForDevice } from "@/lib/receivedBackups";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";

export type DeviceKind = "robot" | "pod" | "tv" | "phone" | "desktop" | "browser";

export interface Device {
  id: string;
  kind: DeviceKind;
  name: string;
  area: string | null;
  dashboardUrl: string | null;
  capabilities: string[];
  offlineScope: string[];
  personId: string;
  watermarks: Record<string, unknown>;
  lastSeenAt: string | null;
  offlineNotifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
  hlc: string;
}

/** The grants plus what the body says about itself, for display and behavior only. Authorization reads grantedCapabilitiesOf().
 * `no_vendor_login` and the legacy sentinel are never taken from a report. */
function allCapabilities(row: { capabilities: string; reportedCapabilities?: string | null }): string[] {
  const reported = (JSON.parse(row.reportedCapabilities ?? "[]") as string[]).filter((c) => c !== "no_vendor_login");
  return [...new Set([...(JSON.parse(row.capabilities) as string[]), ...reported])].filter((c) => c !== CAPABILITIES_REPORTED);
}

/** (plan F5) What pairing and an admin approved: the only list that may authorize a route. A robot's own report never adds to it. */
export function grantedCapabilitiesOf(id: string): string[] {
  const row = db.select({ capabilities: devices.capabilities }).from(devices).where(eq(devices.id, id)).get();
  return row ? (JSON.parse(row.capabilities) as string[]) : [];
}

function toDevice(row: typeof devices.$inferSelect): Device {
  return {
    id: row.id,
    kind: row.kind as DeviceKind,
    name: row.name,
    area: row.area,
    dashboardUrl: row.dashboardUrl,
    capabilities: allCapabilities(row),
    offlineScope: parseOfflineScope(row.offlineScope),
    personId: row.personId,
    watermarks: JSON.parse(row.watermarks) as Record<string, unknown>,
    lastSeenAt: row.lastSeenAt,
    offlineNotifiedAt: row.offlineNotifiedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    hlc: row.hlc,
  };
}

/** Creates the Device row a fresh device token points at. Called only
 * from lib/deviceTokens.ts's issueDeviceToken() - there is no standalone
 * "register a device" route; pairing and token issuance are the same
 * moment. */
export function createDevice(kind: DeviceKind, name: string, personId: string, capabilities: string[] = []): Device {
  const now = new Date().toISOString();
  const cleanName = name.trim().slice(0, 60) || "A device";
  const row = {
    id: newDeviceId(),
    kind,
    name: kind === "robot" ? availableRobotName(cleanName) : cleanName,
    area: null,
    dashboardUrl: null,
    capabilities: JSON.stringify(capabilities),
    reportedCapabilities: null,
    personId,
    offlineScope: "[]",
    watermarks: "{}",
    lastSeenAt: null,
    offlineNotifiedAt: null,
    createdAt: now,
    updatedAt: now,
    hlc: nextHlc(),
  };
  db.insert(devices).values(row).run();
  return toDevice(row);
}

export function touchDevice(id: string): void {
  db.update(devices).set({ lastSeenAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(devices.id, id)).run();
}

/** Every device paired to `personId` - the "Devices" list under Profile.
 * A device with no live token (its last token expired and was pruned) is
 * still listed until this person or an admin explicitly removes it: a
 * TV that hasn't been used in months should still show up to revoke, not
 * silently vanish. */
export function listDevicesForPerson(personId: string): Device[] {
  return db.select().from(devices).where(eq(devices.personId, personId)).all().map(toDevice);
}

/** Any device by id, household-wide - unlike listDevicesForPerson, not scoped
 * to a person: an admin route (ROBOT-DEVICE-01's password rotation, or a
 * future household-wide Devices page) looks a device up this way. */
export function getDeviceById(id: string): Device | null {
  const row = db.select().from(devices).where(eq(devices.id, id)).get();
  return row ? toDevice(row) : null;
}

/** Adds a hub-chosen marker the robot's behavior earned (MOOD-01: `care_mood`). It never takes a name the robot sent, and never removes one. */
export function addDeviceCapability(id: string, capability: string): void {
  const granted = grantedCapabilitiesOf(id);
  if (!getDeviceById(id) || granted.includes(capability)) return;
  db.update(devices).set({ capabilities: JSON.stringify([...granted, capability]) }).where(eq(devices.id, id)).run();
}

/** COMPANION-PROMPT-01: rows written before `reported_capabilities` existed mark "this robot has reported" with this name in the grant list. Unknown is never read as "none". */
export const CAPABILITIES_REPORTED = "capabilities_reported";

/** A robot's state frame carried its declared capabilities: keep them apart from the grants (plan F5), never removing one. */
export function mergeReportedCapabilities(id: string, declared: readonly string[]): void {
  const row = db.select({ reported: devices.reportedCapabilities }).from(devices).where(eq(devices.id, id)).get();
  if (!row) return;
  const previous = JSON.parse(row.reported ?? "[]") as string[];
  const next = [...new Set([...previous, ...declared])].filter((c) => c !== CAPABILITIES_REPORTED);
  if (row.reported !== null && next.length === previous.length) return;
  db.update(devices).set({ reportedCapabilities: JSON.stringify(next) }).where(eq(devices.id, id)).run();
}

/** The robot's declared capability names for its companion prompt, or null when it has never reported them. */
export function reportedCapabilitiesOf(id: string): string[] | null {
  const row = db.select({ capabilities: devices.capabilities, reportedCapabilities: devices.reportedCapabilities }).from(devices).where(eq(devices.id, id)).get();
  if (!row || (row.reportedCapabilities === null && !(JSON.parse(row.capabilities) as string[]).includes(CAPABILITIES_REPORTED))) return null;
  return allCapabilities(row);
}

/** Create a device record before its first token is issued (hosted robots). */
export function createHostedRobot(name: string, personId: string, capabilities: string[] = ["no_vendor_login", "mic", "speaker", "screen", "camera"]): Device {
  return createDevice("robot", name, personId, capabilities ?? ["no_vendor_login", "mic", "speaker", "screen", "camera"]);
}

/** Update only the admin-editable display fields; undefined leaves a field unchanged. */
export type UpdateDeviceResult =
  | { ok: true; device: Device }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "robot_name_taken"; existingName: string };

export function updateDevice(id: string, input: { name?: string; area?: string | null; dashboardUrl?: string | null }): UpdateDeviceResult {
  const current = getDeviceById(id);
  if (!current) return { ok: false, reason: "not_found" };
  if (input.name !== undefined && current.kind === "robot") {
    const taken = findRobotName(input.name, id);
    if (taken) return { ok: false, reason: "robot_name_taken", existingName: taken };
  }
  const changes: Partial<typeof devices.$inferInsert> = { updatedAt: new Date().toISOString(), hlc: nextHlc() };
  if (input.name !== undefined) changes.name = input.name.trim().slice(0, 60);
  if (input.area !== undefined) changes.area = input.area;
  if (input.dashboardUrl !== undefined) changes.dashboardUrl = input.dashboardUrl === null ? null : parseDashboardUrl(input.dashboardUrl);
  db.update(devices).set(changes).where(eq(devices.id, id)).run();
  const device = getDeviceById(id);
  return device ? { ok: true, device } : { ok: false, reason: "not_found" };
}

/** Robot names are spoken to, so only robot peers participate in uniqueness. */
function findRobotName(name: string, exceptId?: string): string | null {
  const normalized = name.trim().toLowerCase();
  const rows = db.select({ id: devices.id, name: devices.name }).from(devices)
    .where(exceptId ? and(eq(devices.kind, "robot"), ne(devices.id, exceptId)) : eq(devices.kind, "robot"))
    .all();
  return rows.find((row) => row.name.trim().toLowerCase() === normalized)?.name ?? null;
}

function availableRobotName(name: string): string {
  if (!findRobotName(name)) return name;
  for (let number = 2; ; number++) {
    const suffix = ` ${number}`;
    const candidate = `${name.slice(0, 60 - suffix.length).trimEnd()}${suffix}`;
    if (!findRobotName(candidate)) return candidate;
  }
}

/** Every device of one kind, household-wide - unlike listDevicesForPerson,
 * not scoped to whoever paired it. ROBOT-DEVICE-01's password-rotation UI
 * needs this: Quick Connect mints a robot's device under whichever admin
 * approved the pairing, so a different admin still needs to see it to
 * rotate its password. Robots are a household concern the way a personal
 * phone or TV isn't, so this stays kind-scoped rather than a general
 * household-wide device list. */
export function listDevicesByKind(kind: DeviceKind): Device[] {
  return db.select().from(devices).where(eq(devices.kind, kind)).all().map(toDevice);
}

/** Deletes the Device row and every token pointing at it - revoking a
 * device revokes its access, full stop, not just its current token. */
/** (plan F19) What the hub holds in memory for a device ends with it: its sockets and its last check-in. */
export function forgetDeviceRuntime(id: string): void {
  // Lazy, like the memory import below: the core does not load the robot features to delete a row.
  (require("@/lib/duplexUsage") as typeof import("@/lib/duplexUsage")).closeDuplexSockets(id);
  (require("@/lib/deviceCommands") as typeof import("@/lib/deviceCommands")).closeDeviceCommandChannel(id);
  (require("@/lib/robotCheckin") as typeof import("@/lib/robotCheckin")).forgetRobotCheckin(id);
  (require("@/lib/wakerSample") as typeof import("@/lib/wakerSample")).forgetWakerSample(id);
}

export function deleteDevice(id: string, personId: string): boolean {
  const row = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, id)).get();
  if (!row || row.personId !== personId) return false;
  const remove = sqlite.transaction(() => {
    const boundIds = sqlite.query("SELECT id FROM memory_records WHERE device_id = ?").all(id) as Array<{ id: string }>;
    // Lazy: keeps this feature out of the core (docs/dev/core-boundary.md).
    const { tombstoneMemoryRecords } = require("@/lib/memory") as typeof import("@/lib/memory");
    tombstoneMemoryRecords(boundIds.map((item) => item.id));
    db.delete(deviceTokens).where(eq(deviceTokens.deviceId, id)).run();
    // Step 8: received_backups.device_id references this row with no
    // cascade - a code review (2026-09-06) found the delete below throwing
    // a foreign-key violation the moment a device that had ever pushed a
    // backup (POST /api/backups/received) was revoked, since nothing
    // cleared this table first.
    deleteReceivedBackupsForDevice(id);
    // FACE-03: a revoked device's already-issued sessions must not keep
    // authenticating for up to 7 more days (sessions.expiresAt's own TTL) -
    // a real gap for a device whose whole reason to be revoked might be
    // "it's compromised," found while wiring the device-gated biometric
    // sync route. Deleting the rows here isn't enough on its own while the
    // 10s in-memory session cache (middleware/auth.ts) could still hand
    // back a cached hit for one of them - invalidateSessionCacheForPerson()
    // covers that, the same "DB delete alone doesn't propagate fast
    // enough" gap its own doc comment already names for the `enabled` flag.
    db.delete(sessions).where(eq(sessions.deviceId, id)).run();
    // A revoked/offline robot must receive a tombstone to prevent a later sync restoring its memories.
    invalidateSessionCacheForPerson(personId);
    // robot_credentials.device_id is deliberately NOT a foreign key (a code
    // review, 2026-09-28): a rotated password needs to survive its device
    // row's own deletion so a re-pair of the same physical unit can find
    // it again by host (robotCredentials.ts's own comment has the story).
    // Nothing to clear here - that row staying behind is the whole point.
    db.delete(devices).where(eq(devices.id, id)).run();
  });
  remove();
  forgetDeviceRuntime(id);
  return true;
}

/** Corrupt or unrecognised scope data grants nothing. */
function parseOfflineScope(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((scope) => scope === "media.offline" || scope === "offline.records") ? parsed : [];
  } catch { return []; }
}

export function setDeviceOfflineScope(id: string, scopes: Array<"media.offline" | "offline.records">): void {
  db.update(devices).set({ offlineScope: JSON.stringify([...new Set(scopes)]), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(devices.id, id)).run();
}

/** Shared surfaces (the robot, a TV, a pod) never keep media: they would read one person's library for everyone in the room. */
export const OFFLINE_NEVER_KINDS: readonly DeviceKind[] = ["robot", "tv", "pod"];
export function mayHoldMediaOffline(device: Pick<Device, "kind">): boolean {
  return !OFFLINE_NEVER_KINDS.includes(device.kind);
}
