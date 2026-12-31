// "Tell me when someone walks in": an owner or admin's own spoken request becomes one camera alert rule (rule I19's in-home limit for
// person notices). It fires from the cameras an admin added and from a robot that ships on (D1), with fixed words and never a name.
import { deleteCameraAlertRule, getCameraAlertRule, saveCameraAlertRule } from "@/lib/perception/cameraAlertStore";
import { deliverRecognitionToCameraAlerts } from "@/lib/perception/frigateMqtt";
import { robotShipsOn } from "@/lib/robotDefaults";
import { isOwnerOrAdmin } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import type { PersonRow } from "@/types";

const PREFIX = "alert-rule-walk-in-";
/** The same person standing around is one arrival: a new one needs this long with no face. */
const ARRIVAL_GAP_MS = 90_000;
const lastFace = new Map<string, number>();

const ruleId = (actor: PersonRow) => `${PREFIX}${actor.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;

export function mayWatchWalkIns(actor: PersonRow): boolean {
  return isOwnerOrAdmin(actor) && speakerAgeBand(actor, new Date()) === "adult";
}

/** The new rule's id, or null when this person may not make one. */
export function addWalkInWatch(actor: PersonRow): string | null {
  if (!mayWatchWalkIns(actor)) return null;
  const id = ruleId(actor);
  saveCameraAlertRule({ id, name: "Someone walks in", enabled: true, cameras: [], match: { kind: "person" }, zones: [], when: { windows: [], home_mode: "any" }, min_confidence: 0.5, cooldown: { seconds: 600, scope: "rule" }, recipients: [actor.id], channels: ["in_app", "robot"], wording: "narration" });
  return id;
}

/** Stops this person's own walk-in watch. False when the id is not theirs or there is none. */
export function removeWalkInWatch(actor: PersonRow, id: string): boolean {
  return id === ruleId(actor) && getCameraAlertRule(id) !== null && deleteCameraAlertRule(id);
}

/** Faces in front of a robot: the first after a quiet spell is somebody walking in. */
export function noteRobotFaces(deviceId: string, count: number, now = Date.now()): void {
  if (count <= 0) return;
  const arrived = now - (lastFace.get(deviceId) ?? -Infinity) > ARRIVAL_GAP_MS;
  lastFace.set(deviceId, now);
  if (!arrived || !robotShipsOn(deviceId)) return;
  const result = { source_id: "source-robot", at: new Date(now).toISOString(), objects: [], people: [{ score: 1 }], vehicles: [], packages: [], carriers: [], narration: "Someone walked in.", confidence: 1, tiers: [], withheld: [] };
  void deliverRecognitionToCameraAlerts(result as never, `robot-${deviceId}-${now}`, (rule) => rule.id.startsWith(PREFIX))
    .catch((error) => console.warn(`[camera-alerts] robot arrival failed: ${(error as Error).message}`));
}

export function __resetWalkInForTests(): void { lastFace.clear(); }
