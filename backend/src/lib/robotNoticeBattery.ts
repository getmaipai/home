// NOTICE-01, first source: the robot's own battery. The body states what it measures (RobotState.power) and where its curve is low
// (warn_volts, urgent_volts); Home holds the reading long enough to believe it, raises the notice and clears it.
import type { RobotState } from "@maipai/spec/gen/ts/robot-state.js";
import { raiseNotice, resolveNotice } from "@/lib/robotNoticeQueue";

type Power = NonNullable<RobotState["power"]>;

const WARN_HOLD_MS = 120_000;
const URGENT_HOLD_MS = 30_000;
/** Readings further apart than this are not one continuous low voltage. */
const MAX_GAP_MS = 60_000;
/** How far above the warn voltage a battery must come back before the notice clears. */
const RECOVERED_VOLTS = 0.3;
const EXPIRES_MS = 30 * 60_000;

type Hold = { seenAt: number; warnSince: number | null; urgentSince: number | null };
const holds = new Map<string, Hold>();
export function __resetRobotNoticeBatteryForTests(): void { holds.clear(); }

export function noteRobotPower(deviceId: string, power: Power | undefined, now: Date = new Date()): void {
  if (!power || power.state === "unknown") return;
  const { volts, warn_volts: warnVolts, urgent_volts: urgentVolts } = power;
  const recovered = volts !== undefined && warnVolts !== undefined && volts >= warnVolts + RECOVERED_VOLTS - 1e-9;
  if (power.state === "plugged" || recovered) {
    holds.delete(deviceId);
    resolveNotice(deviceId, "battery");
    return;
  }
  const at = now.getTime();
  const previous = holds.get(deviceId);
  const running = previous && at - previous.seenAt <= MAX_GAP_MS ? previous : null;
  const measured = (limit: number | undefined) => volts !== undefined && limit !== undefined && volts <= limit;
  const low = warnVolts === undefined ? power.state === "low" : measured(warnVolts);
  const hold: Hold = {
    seenAt: at,
    warnSince: low ? running?.warnSince ?? at : null,
    urgentSince: measured(urgentVolts) ? running?.urgentSince ?? at : null,
  };
  holds.set(deviceId, hold);
  const severity = hold.urgentSince !== null && at - hold.urgentSince >= URGENT_HOLD_MS ? "urgent"
    : hold.warnSince !== null && at - hold.warnSince >= WARN_HOLD_MS ? "normal" : null;
  if (!severity) return;
  raiseNotice({
    deviceId, kind: "battery_low", severity, dedupeKey: "battery", aboutSelf: true, typeId: "robot.battery_low",
    expiresInMs: EXPIRES_MS, fallbackInMs: severity === "urgent" ? 120_000 : 300_000, now,
    facts: {
      ...(volts === undefined ? {} : { volts }),
      ...(power.minutes_left === undefined ? {} : { minutes_left: power.minutes_left }),
      ...(power.estimated === undefined ? {} : { minutes_left_is_a_guess: power.estimated }),
    },
  });
}
