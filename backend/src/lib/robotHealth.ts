// BOT-HEALTH-ASK-01: the latest health record each robot reported (spec RobotState.health), in this process's memory only. A robot's
// turn gets it as background data, so the companion can answer "how's your battery" in its own words; the Status page reads the same
// record. Nothing is filled in: what is missing or older than a state frame is said as unknown, and an estimate is called a guess.
import type { RobotState } from "@maipai/spec/gen/ts/robot-state.js";

type Health = NonNullable<RobotState["health"]>;

/** The same freshness as the rest of the robot's state frame (ROBOT_STATE_STALE_MS). */
const STALE_MS = 45_000;
const latest = new Map<string, { health: Health; at: number }>();
export function __resetRobotHealthForTests(): void { latest.clear(); }

export function noteRobotHealth(deviceId: string, health: Health | undefined, now = Date.now()): void {
  if (health) latest.set(deviceId, { health, at: now });
}

function fresh(deviceId: string, now: number): Health | null {
  const found = latest.get(deviceId);
  return found && now - found.at <= STALE_MS ? found.health : null;
}

/** Text the robot wrote: one line and short, so it stays a label and never reads as an instruction. */
const clean = (text: string, max = 60): string => text.replace(/[\u0000-\u001f\u007f-\u009f[\]]+/g, " ").trim().slice(0, max);

const POWER_WORDS = { plugged: "plugged in", battery: "on battery", low: "on battery and running low", unknown: "unknown" } as const;

export function robotHealthLine(deviceId: string, now = Date.now()): string {
  const health = fresh(deviceId, now);
  const intro = "Your own body's readings, to answer only if asked about your battery, temperature or how you are.";
  if (!health) return `${intro} Power, temperatures, fan and parts: all unknown right now.`;
  const power = health.power;
  const guess = power.estimated ? " (a guess)" : "";
  const minutes = power.minutes_left === undefined ? "Time left: unknown."
    : power.minutes_left_is_floor ? `at least ${Math.round(power.minutes_left)} minutes left${guess}.`
    : `about ${Math.round(power.minutes_left)} minutes left${guess}.`;
  return [
    intro,
    `Power: ${POWER_WORDS[power.state]}${power.volts === undefined ? "" : `, ${power.volts} volts`}.`,
    power.battery_level === undefined ? "Battery level: unknown." : `Battery level: about ${Math.round(power.battery_level * 100)}%${guess}.`,
    minutes,
    health.temperatures.length ? `Temperatures: ${health.temperatures.slice(0, 6).map((t) => `${clean(t.name, 30)} ${Math.round(t.celsius)} C (${t.state})`).join(", ")}.` : "Temperatures: unknown.",
    health.fan ? `Fan: ${health.fan.state}${health.fan.percent === undefined ? "" : `, ${Math.round(health.fan.percent)}%`}.` : "Fan: unknown.",
    health.checks.length ? `Parts: ${health.checks.slice(0, 12).map((c) => `${clean(c.name, 30)}: ${c.state}${c.state === "warn" || c.state === "failed" ? ` (${clean(c.message)})` : ""}`).join("; ")}.` : "Parts: unknown.",
  ].join(" ");
}

/** The robot's row on the Status page, or null when there is nothing fresh and known to show. */
export function robotHealthStatus(deviceId: string, now = Date.now()): { state: "operational" | "degraded" | "down"; reason: string | null } | null {
  const health = fresh(deviceId, now);
  if (!health || health.state === "unknown") return null;
  if (health.state === "ok") return { state: "operational", reason: null };
  const worst = health.checks.find((c) => c.state === health.state);
  return { state: health.state === "failed" ? "down" : "degraded", reason: worst ? clean(worst.message, 160) || null : null };
}
