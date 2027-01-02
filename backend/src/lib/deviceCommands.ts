// ROBOT-CHANNEL-01: durable, typed hub-to-robot commands and the single
// authenticated WebSocket for each paired robot. Commands remain in SQLite
// for 24 hours; an ack is the point at which a command is no longer replayed.
import { ROBOT_LOOK_TO_WAKE_KEY, robotLookToWake } from "@/lib/robotLook";
import { ROBOT_ON_BY_DEFAULT } from "@/lib/robotDefaults";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, isNull, lt } from "drizzle-orm";
import { DeviceCommand, type DeviceCommand as DeviceCommandShape } from "@maipai/spec/gen/ts/device-command.js";
import { RobotChannelFrame } from "@maipai/spec/gen/ts/robot-channel-frame.js";
import type { WSEvents, WSContext } from "hono/ws";
import { db } from "@/db";
import { deviceCommands, devices, settingsValues } from "@/db/schema";
import { updateMutedFromDeviceCommand } from "@/lib/deviceStates";
import { nextHlc } from "@/lib/hlc";
import { getRegistry, getRegistryKey } from "@/lib/settingsRegistry";
import { robotsEnabled } from "@/lib/robots";
import { declineRobotOfferFromChannel, snoozeRobotOffer } from "@/lib/robotOffers";
import { getHouseholdSettingValue, getDeviceSettingValue, getSettingValueForPerson } from "@/lib/settings";

export const DEVICE_COMMAND_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEVICE_HEARTBEAT_MS = 15_000;
/** HANDOFF-01: a "play this" nobody received in a minute must not start a film an hour later. */
export const PLAY_COMMAND_MS = 60_000;
const retentionFor = (kind: string): number => (kind === "play_media" ? PLAY_COMMAND_MS : DEVICE_COMMAND_RETENTION_MS);

type DeviceCommandKind = DeviceCommandShape["kind"];
type DeviceCommandPayload = Record<string, unknown>;
type AlarmAction = "acknowledge" | "quiet_here" | "false_alarm";
type AlarmActionResult = { ok: true; state: string } | { ok: false; status?: number; error: string };
let alarmActionHandler: ((deviceId: string, alarmId: string, action: AlarmAction, evidence: unknown) => AlarmActionResult) | undefined;

export function registerDeviceAlarmActionHandler(handler: typeof alarmActionHandler): void { alarmActionHandler = handler; }
export function isDeviceConnected(deviceId: string): boolean { return connections.has(deviceId); }

interface CommandRow {
  id: string;
  deviceId: string;
  kind: string;
  payload: string;
  issuedAt: string;
  expiresAt: string | null;
  deliveredAt: string | null;
  ackedAt: string | null;
}

interface DeviceCommandEvent {
  type: "device-command";
  id: string;
  kind: DeviceCommandKind;
  payload: DeviceCommandPayload;
  issued_at: string;
  expires_at: string;
  hlc: string;
}

interface ActiveConnection {
  deviceId: string;
  ws: WSContext;
  lastEventId: string | undefined;
  lastHeartbeatAt: number;
  sentIds: Set<string>;
  timer: ReturnType<typeof setInterval> | undefined;
}

const connections = new Map<string, ActiveConnection>();
let heartbeatIntervalMs = DEVICE_HEARTBEAT_MS;

/** (plan F6) The life the sender asked for; an older row has only its kind's default. */
const expiryOf = (row: CommandRow): number => (row.expiresAt ? Date.parse(row.expiresAt) : Date.parse(row.issuedAt) + retentionFor(row.kind));

function eventFromRow(row: CommandRow): DeviceCommandEvent {
  const parts = row.id.split(":");
  const hlc = parts.length >= 4 ? parts.slice(0, 3).join(":") : "0:0:abcdef";
  const command = DeviceCommand.parse({
    id: row.id,
    kind: row.kind,
    payload: JSON.parse(row.payload) as unknown,
    issued_at: row.issuedAt,
    expires_at: new Date(expiryOf(row)).toISOString(),
    hlc,
  }) as DeviceCommandShape;
  return { type: "device-command", ...command } as DeviceCommandEvent;
}

function sendControl(connection: ActiveConnection, message: Record<string, unknown>): void {
  if (connection.ws.readyState !== 1) return;
  try {
    connection.ws.send(JSON.stringify(message));
  } catch {
    // A disconnect can race a send. The durable command remains unacked and
    // the next authenticated connection will replay it with the same id.
  }
}

function commandRows(deviceId: string): CommandRow[] {
  const cutoff = new Date(Date.now() - DEVICE_COMMAND_RETENTION_MS).toISOString();
  const rows = db.select().from(deviceCommands)
    .where(and(eq(deviceCommands.deviceId, deviceId), gte(deviceCommands.issuedAt, cutoff)))
    .orderBy(asc(deviceCommands.issuedAt), asc(deviceCommands.id))
    .all();
  return (rows as CommandRow[]).filter((row) => Date.now() <= expiryOf(row));
}

function replayRows(deviceId: string, lastEventId?: string): CommandRow[] {
  const rows = commandRows(deviceId);
  const cursorIndex = lastEventId ? rows.findIndex((row) => row.id === lastEventId) : -1;
  // A command after the cursor is replayed if it has not been acked. An
  // unacked command at or before the cursor is also retried: the client may
  // have received it but its acknowledgement may have been lost. Acked
  // commands are never sent twice.
  const beforeOrAtCursor = cursorIndex >= 0 ? rows.slice(0, cursorIndex + 1) : [];
  const afterCursor = cursorIndex >= 0 ? rows.slice(cursorIndex + 1) : rows;
  return [...beforeOrAtCursor, ...afterCursor].filter((row) => row.ackedAt === null);
}

function sendCommand(connection: ActiveConnection, row: CommandRow): void {
  if (connection.sentIds.has(row.id) || connection.ws.readyState !== 1) return;
  const event = eventFromRow(row);
  connection.sentIds.add(row.id);
  db.update(deviceCommands)
    .set({ deliveredAt: new Date().toISOString() })
    .where(eq(deviceCommands.id, row.id))
    .run();
  try {
    connection.ws.send(JSON.stringify(event));
  } catch {
    connection.sentIds.delete(row.id);
  }
}

function sendPending(connection: ActiveConnection): void {
  for (const row of replayRows(connection.deviceId, connection.lastEventId)) sendCommand(connection, row);
}

function pruneOldCommands(): void {
  const cutoff = new Date(Date.now() - DEVICE_COMMAND_RETENTION_MS).toISOString();
  db.delete(deviceCommands).where(lt(deviceCommands.issuedAt, cutoff)).run();
  db.delete(deviceCommands).where(and(eq(deviceCommands.kind, "play_media"), lt(deviceCommands.issuedAt, new Date(Date.now() - PLAY_COMMAND_MS).toISOString()))).run();
}

/** Persist and, when connected, deliver a typed command. Its id contains
 * the HLC prefix so replay reproduces the exact validated spec envelope. */
export function issueDeviceCommand(
  deviceId: string,
  kind: DeviceCommandKind,
  payload: DeviceCommandPayload,
  expiresInMs = retentionFor(kind),
): DeviceCommandShape {
  pruneOldCommands();
  const issuedAt = new Date().toISOString();
  const hlc = nextHlc();
  const id = `${hlc}:${randomUUID()}`;
  const command = DeviceCommand.parse({
    id,
    kind,
    payload,
    issued_at: issuedAt,
    expires_at: new Date(Date.parse(issuedAt) + expiresInMs).toISOString(),
    hlc,
  }) as DeviceCommandShape;
  db.insert(deviceCommands).values({
    id,
    deviceId,
    kind,
    payload: JSON.stringify(payload),
    issuedAt,
    expiresAt: command.expires_at,
    deliveredAt: null,
    ackedAt: null,
  }).run();
  const connection = connections.get(deviceId);
  if (connection) sendPending(connection);
  return command;
}

/** Validate and send a command to the current live connection without creating a replayable database row. */
export function sendEphemeralDeviceCommand(
  deviceId: string,
  kind: DeviceCommandKind,
  payload: DeviceCommandPayload,
  expiresInMs = DEVICE_COMMAND_RETENTION_MS,
): boolean {
  return sendEphemeralCommandWithId(deviceId, kind, payload, expiresInMs) !== null;
}

/** PROACT-03: what a robot says in its ack of a spoken command. `result` is "said" or "refused:<reason>"; an older robot sends neither. */
export interface CommandAckResult { result: string | null; heardBySomeone: boolean | null; /** The body says what its microphone caught was its own voice (`self_voice` or `replay_suspect`). Never a person. */ selfVoice: boolean }
const ackWaiters = new Map<string, { deviceId: string; done: (value: CommandAckResult | null) => void; timer: ReturnType<typeof setTimeout> }>();

/** Like `sendEphemeralDeviceCommand` (live only, never replayed) and also reports the robot's own answer: `null` on timeout or a closed link. */
export function sendEphemeralDeviceCommandForAck(deviceId: string, kind: DeviceCommandKind, payload: DeviceCommandPayload, timeoutMs = 20_000): Promise<CommandAckResult | null> | null {
  const id = sendEphemeralCommandWithId(deviceId, kind, payload, timeoutMs);
  if (id === null) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { ackWaiters.delete(id); resolve(null); }, timeoutMs);
    ackWaiters.set(id, { deviceId, done: resolve, timer });
  });
}

function sendEphemeralCommandWithId(
  deviceId: string,
  kind: DeviceCommandKind,
  payload: DeviceCommandPayload,
  expiresInMs: number,
): string | null {
  const connection = connections.get(deviceId);
  if (!connection || connection.ws.readyState !== 1) return null;
  const issuedAt = new Date().toISOString();
  const hlc = nextHlc();
  const command = DeviceCommand.parse({
    id: `${hlc}:${randomUUID()}`,
    kind,
    payload,
    issued_at: issuedAt,
    expires_at: new Date(Date.parse(issuedAt) + expiresInMs).toISOString(),
    hlc,
  }) as DeviceCommandShape;
  try {
    connection.ws.send(JSON.stringify({ type: "device-command", ...command }));
    return command.id;
  } catch {
    return null;
  }
}

/** The robot ids paired under one person, shared by settings notifications and derived asset refreshes. */
export function listRobotsPairedUnderPerson(personId: string): string[] {
  return db.select({ id: devices.id }).from(devices)
    .where(and(eq(devices.personId, personId), eq(devices.kind, "robot")))
    .all().map((device) => device.id);
}

/** Device/person scope changes go to that person's paired robots only. */
export function publishSettingsChanged(scope: string, key: string, value: unknown): void {
  const definition = getRegistryKey(key);
  if (!definition || definition.secret) return;
  let robotIds: string[] = [];
  const deviceScope = /^device:([a-z0-9-]+)$/.exec(scope);
  if (deviceScope) {
    const device = db.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.id, deviceScope[1]!), eq(devices.kind, "robot"))).get();
    if (device) robotIds = [device.id];
  } else {
    const personScope = /^person:([a-z0-9-]+)$/.exec(scope);
    if (!personScope) return;
    robotIds = listRobotsPairedUnderPerson(personScope[1]!);
  }
  for (const deviceId of robotIds) {
    // A reset falls back per robot (RULES D1), not to the shared default the caller passed.
    const effective = key === ROBOT_LOOK_TO_WAKE_KEY ? robotLookToWake(deviceId)
      : deviceScope && key in ROBOT_ON_BY_DEFAULT ? getDeviceSettingValue(deviceId, key) : value;
    // Child or teen controls change what the unset abilities read as, so the robot gets them all again.
    if (key === "robot.controls") replacePendingSettingsSnapshot(deviceId, robotSettingsSnapshot(deviceId));
    else issueDeviceCommand(deviceId, "settings_changed", { values: { [key]: effective } });
  }
}

/** A role or age change moves what the unset D1 abilities read as, so that person's robots get their settings again. */
export function resendRobotSettings(personId: string): void {
  for (const deviceId of listRobotsPairedUnderPerson(personId)) replacePendingSettingsSnapshot(deviceId, robotSettingsSnapshot(deviceId));
}

/** Explicitly stored settings that this robot consumes, resolved at connect time. */
function robotSettingsSnapshot(deviceId: string): Record<string, unknown> {
  const device = db.select({ personId: devices.personId }).from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.kind, "robot"))).get();
  if (!device) return {};
  const values: Record<string, unknown> = {};
  for (const key of getRegistry()) {
    if (!key.honoured_by.includes("bot") || key.secret) continue;
    const scope = key.scope === "device" ? `device:${deviceId}` : key.scope === "person" ? (device.personId ? `person:${device.personId}` : "") : "household";
    if (!scope) continue;
    // D1: a robot ability is sent even when nobody stored it, since what it reads as is Home's to decide.
    if (!(key.key in ROBOT_ON_BY_DEFAULT) && !db.select({ key: settingsValues.key }).from(settingsValues)
      .where(and(eq(settingsValues.scope, scope), eq(settingsValues.key, key.key))).get()) continue;
    const value = key.scope === "device" ? getDeviceSettingValue(deviceId, key.key)
      : key.scope === "person" ? getSettingValueForPerson(device.personId!, key.key)
      : getHouseholdSettingValue(key.key);
    if (value !== undefined) values[key.key] = value;
  }
  // The robot keeps look to wake off until Home says, so the effective value always goes, stored or not (RULES D1).
  values[ROBOT_LOOK_TO_WAKE_KEY] = robotLookToWake(deviceId);
  return values;
}

function replacePendingSettingsSnapshot(deviceId: string, values: Record<string, unknown>): void {
  db.delete(deviceCommands).where(and(eq(deviceCommands.deviceId, deviceId), eq(deviceCommands.kind, "settings_changed"), isNull(deviceCommands.ackedAt))).run();
  if (Object.keys(values).length) {
    pruneOldCommands();
    const issuedAt = new Date().toISOString();
    const hlc = nextHlc();
    const id = `${hlc}:${randomUUID()}`;
    db.insert(deviceCommands).values({ id, deviceId, kind: "settings_changed", payload: JSON.stringify({ values }), issuedAt, deliveredAt: null, ackedAt: null }).run();
    const connection = connections.get(deviceId);
    if (connection) sendPending(connection);
  }
}

/** The asset store calls this after a device manifest changes. */
export function publishAssetChanged(manifestVersion: string, deviceId?: string): void {
  const robots = deviceId
    ? db.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.kind, "robot"))).all()
    : db.select({ id: devices.id }).from(devices).where(eq(devices.kind, "robot")).all();
  for (const robot of robots) issueDeviceCommand(robot.id, "asset_changed", { manifest_version: manifestVersion });
}

function ackCommand(deviceId: string, id: string, muted: boolean | undefined): boolean {
  const row = db.select({ id: deviceCommands.id, kind: deviceCommands.kind }).from(deviceCommands)
    .where(and(eq(deviceCommands.id, id), eq(deviceCommands.deviceId, deviceId), isNull(deviceCommands.ackedAt))).get();
  if (!row) return false;
  const ackedAt = new Date().toISOString();
  // A delivered play command is removed, so the table never holds a record of what was played.
  if (row.kind === "play_media") db.delete(deviceCommands).where(eq(deviceCommands.id, id)).run();
  else db.update(deviceCommands).set({ ackedAt }).where(eq(deviceCommands.id, id)).run();
  if (muted !== undefined) updateMutedFromDeviceCommand(deviceId, muted);
  return true;
}

function isDeviceHeartbeat(value: unknown): value is { type: "heartbeat"; device_time: string } {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return message.type === "heartbeat" && typeof message.device_time === "string" && Number.isFinite(Date.parse(message.device_time));
}

function isDeviceAck(value: unknown): value is { type: "ack"; id: string; state?: { muted?: boolean } } {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  if (message.type !== "ack" || typeof message.id !== "string") return false;
  if (message.state === undefined) return true;
  if (typeof message.state !== "object" || message.state === null) return false;
  const state = message.state as Record<string, unknown>;
  return state.muted === undefined || typeof state.muted === "boolean";
}

function parseAlarmAction(value: unknown): { alarm_id: string; action: AlarmAction; evidence: unknown } | null {
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  if (message.type !== "alarm_action" || typeof message.alarm_id !== "string" || !["acknowledge", "quiet_here", "false_alarm"].includes(String(message.action))) return null;
  return { alarm_id: message.alarm_id, action: message.action as AlarmAction, evidence: message.speaker_evidence };
}

function disposeConnection(connection: ActiveConnection, code?: number, reason?: string): void {
  if (connection.timer) clearInterval(connection.timer);
  connection.timer = undefined;
  if (connections.get(connection.deviceId) === connection) connections.delete(connection.deviceId);
  if (code !== undefined) connection.ws.close(code, reason);
}

/** Hono's existing Bun WebSocket adapter invokes these after the existing
 * device-session middleware has authenticated and scoped the robot. */
export function deviceCommandWebSocket(deviceId: string, lastEventId?: string, screen = false): WSEvents {
  let connection: ActiveConnection | undefined;
  return {
    onOpen(_event, ws) {
      if (!screen && !robotsEnabled()) {
        ws.close(4403, "robots_off");
        return;
      }
      const previous = connections.get(deviceId);
      if (previous) disposeConnection(previous, 4001, "replaced by a newer device connection");
      connection = {
        deviceId,
        ws,
        lastEventId,
        lastHeartbeatAt: Date.now(),
        sentIds: new Set(),
        timer: undefined,
      };
      connections.set(deviceId, connection);
      if (!screen) replacePendingSettingsSnapshot(deviceId, robotSettingsSnapshot(deviceId));
      // OFFER-SOON-01: a robot that just connected is sent what is queued for it now, not at the next minute's round. Loaded on demand
      // because the offers module imports this one; a failure here never stops the channel from opening.
      if (!screen) void import("@/lib/robotOffers").then((offers) => offers.dispatchRobotOffersSoon()).catch(() => undefined);
      // Every new session gets the current hub clock as a spec command;
      // subsequent heartbeat frames carry hub_time so the client can track drift.
      const hubTime = new Date().toISOString();
      issueDeviceCommand(deviceId, "time", { hub_time: hubTime });
      sendPending(connection);
      connection.timer = setInterval(() => {
        if (!connection) return;
        if (Date.now() - connection.lastHeartbeatAt > heartbeatIntervalMs * 3) {
          disposeConnection(connection, 4000, "device heartbeat timed out");
          return;
        }
        sendControl(connection, { type: "heartbeat", hub_time: new Date().toISOString() });
      }, heartbeatIntervalMs);
    },
    onMessage(event, ws) {
      if (!connection || typeof event.data !== "string") return;
      let message: unknown;
      try {
        message = JSON.parse(event.data) as unknown;
      } catch {
        sendControl(connection, { type: "error", message: "malformed control message" });
        return;
      }
      if (isDeviceHeartbeat(message)) {
        connection.lastHeartbeatAt = Date.now();
        const hubTime = new Date().toISOString();
        sendControl(connection, {
          type: "heartbeat_ack",
          hub_time: hubTime,
          device_time: message.device_time,
          drift_ms: Date.parse(hubTime) - Date.parse(message.device_time),
        });
        return;
      }
      if (isDeviceAck(message)) {
        const waiter = ackWaiters.get(message.id);
        if (waiter && waiter.deviceId === deviceId) {
          clearTimeout(waiter.timer); ackWaiters.delete(message.id);
          // A body's answer rides at the top of the ack or, from the shared bot-host channel, inside `state`.
          const top = message as unknown as Record<string, unknown>;
          const inner = top.state && typeof top.state === "object" ? top.state as Record<string, unknown> : {};
          const raw = { result: top.result ?? inner.result, heard_by_someone: top.heard_by_someone ?? inner.heard_by_someone, self_voice: top.self_voice ?? inner.self_voice, replay_suspect: top.replay_suspect ?? inner.replay_suspect };
          waiter.done({ result: typeof raw.result === "string" ? raw.result.slice(0, 40) : null, heardBySomeone: typeof raw.heard_by_someone === "boolean" ? raw.heard_by_someone : null, selfVoice: raw.self_voice === true || raw.replay_suspect === true });
          return;
        }
        const muted = message.state?.muted;
        if (!ackCommand(deviceId, message.id, muted)) {
          sendControl(connection, { type: "ack_rejected", id: message.id });
          return;
        }
        connection.lastEventId = message.id;
        return;
      }
      // A screen only beats and acks; the robot's frames are not its to send.
      if (screen) {
        sendControl(connection, { type: "error", message: "unknown device channel message" });
        return;
      }
      const alarmAction = parseAlarmAction(message);
      if (alarmAction) {
        const result = alarmActionHandler?.(deviceId, alarmAction.alarm_id, alarmAction.action, alarmAction.evidence) ?? { ok: false as const, error: "Alarm actions are unavailable" };
        sendControl(connection, { type: result.ok ? "alarm_action_accepted" : "alarm_action_rejected", alarm_id: alarmAction.alarm_id, ...(result.ok ? { state: result.state } : { message: result.error }) });
        return;
      }
      const kind = typeof message === "object" && message !== null ? (message as Record<string, unknown>).kind : undefined;
      if (kind === "offer_answer" || kind === "offer_snooze") {
        const frame = RobotChannelFrame.safeParse(message);
        if (!frame.success || (frame.data.kind !== "offer_answer" && frame.data.kind !== "offer_snooze")) {
          sendControl(connection, { type: "error", message: "invalid offer answer: source must be voice" });
          return;
        }
        // INITIATIVE-01: the frame only carries that the robot heard a voice. A snooze and a decline are applied here;
        // an accept is never applied from a frame, because the words are checked in the turn that speaks the offer
        // (POST /api/turn with ask_answer {offer_id, approved}). The robot is told to open that turn.
        const payload = frame.data.payload;
        if (frame.data.kind === "offer_snooze") {
          sendControl(connection, { type: snoozeRobotOffer(deviceId, payload.offer_id) ? "offer_snoozed" : "offer_stale", offer_id: payload.offer_id });
        } else if (!(payload as { approved: boolean }).approved) {
          sendControl(connection, { type: declineRobotOfferFromChannel(deviceId, payload.offer_id) ? "offer_declined" : "offer_stale", offer_id: payload.offer_id });
        } else {
          sendControl(connection, { type: "offer_turn", offer_id: payload.offer_id });
        }
        return;
      }
      sendControl(connection, { type: "error", message: "unknown device channel message" });
      // `ws` is retained here so malformed input never throws out of Bun's
      // callback path, which cannot recover from an uncaught handler error.
      void ws;
    },
    onClose() {
      if (connection) disposeConnection(connection);
      connection = undefined;
    },
    onError() {
      if (connection) disposeConnection(connection);
      connection = undefined;
    },
  };
}

/** Close on revocation and during the test DB reset. */
export function closeDeviceCommandChannel(deviceId: string): void {
  const connection = connections.get(deviceId);
  if (connection) disposeConnection(connection, 4003, "device session revoked");
}

/** Close every connected robot channel when the household switch is turned off. */
export function closeRobotDeviceCommandChannels(): void {
  for (const [deviceId, connection] of connections) {
    const device = db.select({ kind: devices.kind }).from(devices).where(eq(devices.id, deviceId)).get();
    if (device?.kind === "robot") disposeConnection(connection, 4403, "robots_off");
  }
}

export function __resetDeviceCommandsForTests(): void {
  for (const connection of connections.values()) disposeConnection(connection, 4003, "test reset");
  connections.clear();
  heartbeatIntervalMs = DEVICE_HEARTBEAT_MS;
}

/** Keep real production cadence while letting the heartbeat test exercise
 * both directions without a 15-second wall-clock delay. */
export function __setDeviceHeartbeatIntervalForTests(intervalMs: number): void {
  heartbeatIntervalMs = intervalMs;
}
