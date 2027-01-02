// The floor (owner-approved design, 2027-01-02): after a wake, a robot's lines are answered without asking who is speaking. It is one
// state per robot device, so a reconnect inside it keeps it. It opens on a wake (the wake phrase or the name in the words, or the robot's
// own wake message, also in the middle of a session), stays open while an answer is being made and played, is renewed for
// `seconds` after each answer finishes, and closes for good two minutes after the last wake. Home tells the robot each change, so the
// robot's listening signs can show exactly this state (commons bot-host speech/duplex_wire.py, message `floor`).
import { getDeviceSettingValue } from "@/lib/settings";

/** How long the floor stays open after a wake, before the first answer. */
export const FLOOR_AFTER_WAKE_MS = 30_000;
/** The floor closes this long after the last wake, even if lines keep coming: it bounds a television that keeps getting answered. */
export const FLOOR_CAP_MS = 120_000;
/** Seconds the floor stays open after each answer finishes playing (owner, 2027-01-02: 12), The device setting robot.follow_up.seconds
 * (default 8 in the shared spec, for the rules outside the floor) lengthens it when it is set higher; it never shortens it. */
export const FLOOR_SECONDS = 12;
/** The longest Home takes to answer a quiet wake. The robot drops a quiet wake only after this, so the wait has one definition. */
export const QUIET_WAKE_WAIT_S = 10;

export type FloorCloseReason = "quiet" | "cap" | "dismissed" | "sleep" | "closed";
export type FloorMessage =
  | { type: "floor"; open: true; seconds: number; quiet_wake_wait_s?: number }
  | { type: "floor"; open: false; reason: FloorCloseReason; quiet_wake_wait_s?: number };

export interface Floor {
  /** A person woke the robot: the floor opens, and the two minute limit starts again. */
  wake(nowMs?: number): void;
  /** A line was taken inside the floor: it stays open until that line's answer has finished. */
  lineTaken(nowMs?: number): void;
  /** An answer finished (or will finish) at `atMs`: the floor stays open `seconds` more, never past the limit. */
  answered(atMs?: number): void;
  /** A taken line ended with no answer to play (set aside later, failed, timed out): the floor counts its quiet from now. */
  lineEnded(): void;
  /** May "I did not catch that" be said now? Once per floor; outside the floor always. It never renews the floor. */
  mayExcuse(nowMs?: number): boolean;
  close(reason: FloorCloseReason): void;
  isOpen(nowMs?: number): boolean;
  /** A line whose speech began `saidAgoMs` ago: true when the floor is open, or was still open when the person began to speak and has only
   * run out since (the quiet or the two minute limit). A line that starts inside the floor is a floor line even if it ends after it. After the
   * quiet ran out, taking such a line opens the floor again under the same two minute limit. */
  takes(saidAgoMs?: number, nowMs?: number): boolean;
  /** The robot itself heard its wake word (or felt a touch) just now: `wake()`, and the moment is kept for `sinceRobotWakeMs`. */
  robotWoke(nowMs?: number): void;
  /** How long ago the robot itself last reported a wake, in milliseconds, or null when it has not since the floor opened or the floor is closed. */
  sinceRobotWakeMs(nowMs?: number): number | null;
  /** A line was set aside while the floor was open. This must stay 0; hub-diag shows it. */
  noteSetAside(reason: string): void;
  setAside(): number;
  /** The state now, as the message a robot gets at session start. */
  message(nowMs?: number): FloorMessage;
  /** Every change, as the message to send. Returns the unsubscribe. */
  subscribe(listener: (message: FloorMessage) => void): () => void;
}

interface State { robotWakeAt: number | null; ranOut: { at: number; wakeAt: number; reason: FloorCloseReason } | null; wakeAt: number | null; openUntil: number; answering: boolean; excused: boolean; setAside: number; timer: ReturnType<typeof setTimeout> | null; listeners: Set<(message: FloorMessage) => void> }

const floors = new Map<string, Floor>();
let clock: () => number = Date.now;

function secondsFor(deviceId: string): number {
  let set = Number.NaN;
  try { set = Number(getDeviceSettingValue(deviceId, "robot.follow_up.seconds")); } catch { /* no such device setting: the default */ }
  return Number.isFinite(set) ? Math.min(60, Math.max(FLOOR_SECONDS, set)) : FLOOR_SECONDS;
}

function makeFloor(deviceId: string): Floor {
  const state: State = { robotWakeAt: null, ranOut: null, wakeAt: null, openUntil: 0, answering: false, excused: false, setAside: 0, timer: null, listeners: new Set() };
  const capAt = (): number => (state.wakeAt === null ? 0 : state.wakeAt + FLOOR_CAP_MS);
  const isOpen = (nowMs = clock()): boolean => state.wakeAt !== null && nowMs < capAt() && (state.answering || nowMs < state.openUntil);
  const tell = (message: FloorMessage): void => { for (const listener of state.listeners) { try { listener(message); } catch { /* a closed socket never stops the floor */ } } };
  const openMessage = (nowMs: number): FloorMessage => ({ type: "floor", open: true, seconds: Math.max(1, Math.ceil((Math.min(state.answering ? capAt() : state.openUntil, capAt()) - nowMs) / 1000)) });
  const shut = (reason: FloorCloseReason): void => {
    const was = state.wakeAt !== null;
    // Only a floor that ran out by itself can still take a line begun inside it; a dismissal or a sleep request ends it for good.
    state.ranOut = was && (reason === "quiet" || reason === "cap") ? { at: Math.min(clock(), reason === "cap" ? capAt() : Math.min(state.openUntil, capAt())), wakeAt: state.wakeAt!, reason } : null; // the moment it ran out, not the moment that was noticed
    state.wakeAt = null; state.robotWakeAt = null; state.openUntil = 0; state.answering = false;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (was) tell({ type: "floor", open: false, reason });
  };
  /** One timer for the next moment the floor may close by itself: the end of the quiet, or the two minute limit. */
  const arm = (nowMs: number): void => {
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (state.wakeAt === null) return;
    const at = state.answering ? capAt() : Math.min(state.openUntil, capAt());
    state.timer = setTimeout(() => {
      state.timer = null;
      const now = clock();
      if (state.wakeAt === null) return;
      if (now >= capAt()) shut("cap");
      else if (!isOpen(now)) shut("quiet");
      else arm(now);
    }, Math.max(0, at - nowMs) + 5);
    state.timer.unref?.();
  };
  return {
    wake(nowMs = clock()) {
      state.wakeAt = nowMs;
      state.ranOut = null;
      state.excused = false;
      state.openUntil = Math.max(state.openUntil, nowMs + FLOOR_AFTER_WAKE_MS);
      arm(nowMs);
      tell(openMessage(nowMs));
    },
    lineTaken(nowMs = clock()) {
      if (!isOpen(nowMs)) return;
      state.answering = true;
      arm(nowMs);
    },
    answered(atMs = clock()) {
      const now = clock();
      if (state.wakeAt === null || now >= capAt()) return;
      if (!state.answering && !isOpen(now)) return; // an answer given outside the floor does not open it
      state.answering = false;
      state.openUntil = Math.min(Math.max(atMs, now) + secondsFor(deviceId) * 1000, capAt());
      arm(now);
      tell(openMessage(now));
    },
    lineEnded() { if (state.answering) this.answered(); },
    mayExcuse(nowMs = clock()) { if (!isOpen(nowMs)) return true; if (state.excused) return false; state.excused = true; return true; },
    takes(saidAgoMs, nowMs = clock()) {
      if (isOpen(nowMs)) return true;
      // The timer may not have fired yet: a floor whose time is up is closed here first, so the moment it ran out is known.
      if (state.wakeAt !== null) shut(nowMs >= capAt() ? "cap" : "quiet");
      const out = state.ranOut;
      if (!out || typeof saidAgoMs !== "number" || !(saidAgoMs > 0) || nowMs - saidAgoMs >= out.at) return false;
      state.ranOut = null;
      if (out.reason === "quiet" && nowMs < out.wakeAt + FLOOR_CAP_MS) { state.wakeAt = out.wakeAt; state.openUntil = nowMs + 1000; arm(nowMs); tell(openMessage(nowMs)); }
      return true;
    },
    robotWoke(nowMs = clock()) { this.wake(nowMs); state.robotWakeAt = nowMs; },
    sinceRobotWakeMs(nowMs = clock()) { return state.wakeAt === null || state.robotWakeAt === null ? null : Math.max(0, nowMs - state.robotWakeAt); },
    close: shut,
    isOpen,
    noteSetAside(reason: string) { state.setAside += 1; console.info(`[robot-floor] set_aside=1 reason=${reason} total=${state.setAside}`); },
    setAside: () => state.setAside,
    message(nowMs = clock()) { return { ...(isOpen(nowMs) ? openMessage(nowMs) : { type: "floor" as const, open: false as const, reason: "closed" as const }), quiet_wake_wait_s: QUIET_WAKE_WAIT_S }; },
    subscribe(listener) { state.listeners.add(listener); return () => { state.listeners.delete(listener); }; },
  };
}

/** The floor of one robot device. */
export function floorFor(deviceId: string): Floor {
  let floor = floors.get(deviceId);
  if (!floor) { floor = makeFloor(deviceId); floors.set(deviceId, floor); }
  return floor;
}

/** True while any robot's floor is open: a hub restart would cut a conversation. */
export function anyFloorOpen(nowMs = clock()): boolean { for (const floor of floors.values()) if (floor.isOpen(nowMs)) return true; return false; }

/** Lines set aside inside an open floor since the hub started, over every robot. Must be 0. */
export function floorSetAsideTotal(): number { let total = 0; for (const floor of floors.values()) total += floor.setAside(); return total; }

export function __resetFloorsForTests(now?: () => number): void { for (const floor of floors.values()) floor.close("closed"); floors.clear(); clock = now ?? Date.now; }
