// The rules half of the spoken camera watches (walkInWatch.ts delivers them): who may ask, and the one camera alert rule a watch is.
// Kept apart from delivery so the tool that makes a watch does not load the camera pipeline.
import { deleteCameraAlertRule, getCameraAlertRule, listCameraAlertRules, saveCameraAlertRule } from "@/lib/perception/cameraAlertStore";
import { isOwnerOrAdmin } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import type { WatchKind } from "@/lib/parseWatchSentence";
import type { PersonRow } from "@/types";

/** `cameras: ["source-robot"]` keeps a two-look watch off admin cameras, which report single events. */
export const WATCHES: Record<WatchKind, { prefix: string; name: string; text: string; cameras: string[]; match: "person" | "unknown_person"; channels: Array<"in_app" | "robot"> }> = {
  walk_in: { prefix: "alert-rule-walk-in-", name: "Someone walks in", text: "Someone walked in.", cameras: [], match: "person", channels: ["in_app", "robot"] },
  visitor: { prefix: "alert-rule-visitor-", name: "A visitor is here", text: "Someone I do not recognize is here.", cameras: ["source-robot"], match: "unknown_person", channels: ["in_app", "robot"] },
  // In app only: a robot does not say this out loud beside the person (rule I17 bars unasked talk about a body).
  doze: { prefix: "alert-rule-doze-", name: "Someone dozes off", text: "Someone seems to be dozing.", cameras: ["source-robot"], match: "person", channels: ["in_app"] },
};

const ruleId = (kind: WatchKind, actor: PersonRow) => `${WATCHES[kind].prefix}${actor.id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
export const asked = (kind: WatchKind) => listCameraAlertRules().some((rule) => rule.id.startsWith(WATCHES[kind].prefix));

export function mayWatchWalkIns(actor: PersonRow): boolean {
  return isOwnerOrAdmin(actor) && speakerAgeBand(actor, new Date()) === "adult";
}

/** The new rule's id, or null when this person may not make one. */
export function addWalkInWatch(actor: PersonRow, kind: WatchKind = "walk_in"): string | null {
  if (!mayWatchWalkIns(actor)) return null;
  const id = ruleId(kind, actor);
  const { name, cameras, match, channels } = WATCHES[kind];
  saveCameraAlertRule({ id, name, enabled: true, cameras, match: { kind: match }, zones: [], when: { windows: [], home_mode: "any" }, min_confidence: 0.5, cooldown: { seconds: 600, scope: "rule" }, rearm_seconds: 600, recipients: [actor.id], channels, wording: "narration" });
  return id;
}

/** Stops this person's own spoken camera watch. False when the id is not theirs or there is none. */
export function removeWalkInWatch(actor: PersonRow, id: string): boolean {
  return (Object.keys(WATCHES) as WatchKind[]).some((kind) => id === ruleId(kind, actor)) && getCameraAlertRule(id) !== null && deleteCameraAlertRule(id);
}
