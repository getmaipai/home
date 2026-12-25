// SELF-01: builds this turn's self facts from the real sources (robot state, last picture with its age, room, the clock, what was asked).
// Every fact carries its source and age. Nothing here invents a value: an unreported reading is simply absent.
import { getDeviceById } from "@/lib/devices";
import { robotStatus } from "@/lib/robotStatusHistory";
import { sceneFor } from "@/lib/robotVision";
import { roomCueLine } from "@/lib/placeRoom";
import type { SelfFact, SelfFactsInput } from "@/lib/selfFacts";

export interface SelfFactsTurn {
  surface: string;
  deviceId?: string | null;
  now: number;
  /** What the person said this turn, already sanitized upstream; kept to a short label here. */
  asked?: string | null;
  /** The companion's own recent actions, from an action log when one exists. */
  recentActions?: readonly { text: string; at: number }[];
  /** The companion's own mood with this person (companionMood.ts), when one is kept. */
  mood?: SelfFact | null;
}

const secondsSince = (now: number, at: number): number => Math.max(0, Math.round((now - at) / 1000));

export function selfFactsForTurn(turn: SelfFactsTurn): SelfFactsInput {
  const facts: SelfFact[] = [{ key: "time", value: new Date(turn.now).toISOString().slice(0, 16).replace("T", " ") + " UTC", source: "clock", ageSeconds: 0 }];
  const robot = turn.surface === "robot" && turn.deviceId ? turn.deviceId : null;
  if (robot) {
    const name = getDeviceById(robot)?.name ?? "robot";
    const status = robotStatus(robot, name, turn.now);
    const seen = status.last_seen ? Date.parse(status.last_seen) : NaN;
    const age = Number.isFinite(seen) ? secondsSince(turn.now, seen) : null;
    if (status.docked !== null && status.docked !== undefined) facts.push({ key: "docked", value: status.docked ? "docked" : "not docked", source: "robot state", ageSeconds: age });
    if (status.posture) facts.push({ key: "posture", value: String(status.posture), source: "robot state", ageSeconds: age });
    if (status.activity) facts.push({ key: "activity", value: String(status.activity), source: "robot state", ageSeconds: age });
    const level = status.power?.battery_level;
    if (typeof level === "number") facts.push({ key: "battery", value: `about ${Math.round(level * 100)} percent`, source: "robot state", ageSeconds: age });
    const scene = sceneFor(robot, turn.now);
    if (scene?.caption) facts.push({ key: "scene", value: scene.caption, source: "camera", ageSeconds: secondsSince(turn.now, scene.captionAt ?? scene.at) });
    const room = roomCueLine(robot);
    const named = room?.match(/you are in ([^.]+)\./);
    if (named) facts.push({ key: "room", value: named[1]!, source: "room", ageSeconds: null });
  }
  if (turn.asked) facts.push({ key: "asked", value: turn.asked.replace(/\s+/g, " ").slice(0, 60), source: "this turn", ageSeconds: 0 });
  for (const action of (turn.recentActions ?? []).slice(-3)) facts.push({ key: "recent_action", value: action.text, source: "action log", ageSeconds: secondsSince(turn.now, action.at) });
  if (turn.mood) facts.push(turn.mood);
  return { hasBody: robot !== null, facts };
}
