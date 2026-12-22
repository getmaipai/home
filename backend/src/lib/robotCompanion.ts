// ROBOT-COMPANION-01 and DYNAMIC-COMPANION-01 (owner's rulings, 2026-10-21, docs/design/dynamic-companions-2026-10-21.md): an admin
// assigns each robot a controls level (child, teen or adult) and a companion. The robot's controls level sets the band of its turns,
// never the companion. A companion declares an audience floor: `all` (dynamic, adapts to the band) or `teen` / `adult` (explicit,
// usable only on a robot at or above that level). This file is the one definition of the pairing rule. A robot with no companion, or
// one whose companion no longer fits its controls, reads as "none": the strictest (child) result, exactly as before.
import type { AgeBand } from "@/lib/ageBand";
import { stricterBand } from "@/lib/audience";
export { stricterBand };
import { getDeviceSettingValue, getPersonSettingValue, personSettingIsSet } from "@/lib/settings";
import { listPackageIds, loadManifestOnly } from "@/lib/plugins";
import { getHouseholdCompanion, isLinkId, linkOf, listHouseholdCompanionIds } from "@/lib/householdCompanions";

export const ROBOT_CONTROLS_KEY = "robot.controls";
export const ROBOT_COMPANION_KEY = "robot.companion.id";
export const ROBOT_GUISE_KEY = "robot.companion.guise";

const RANK: Record<AgeBand, number> = { child: 0, teen: 1, adult: 2 };
const COMPANION_WORD: Record<AgeBand, string> = { child: "all-ages", teen: "all-ages or teen", adult: "all-ages, teen or adult" };

export type CompanionAudience = "all" | "teen" | "adult";
const FLOOR: Record<CompanionAudience, AgeBand> = { all: "child", teen: "teen", adult: "adult" };

/** One bundled companion as this file needs it. Read from the package manifests directly (not from persona.ts) so this file stays
 * importable from the turn's band code without pulling the persona catalog into the package host's import cycle. `floor` is the lowest
 * controls level a robot may have to use it (`all` is child). */
export interface CompanionInfo { id: string; name: string; audience: CompanionAudience; floor: AgeBand }

/** The companion's audience: its manifest `companion.audience`, else read from `min_role` (child or guest: all, teen: teen, anything higher: adult). */
export function companionAudienceOf(audience: CompanionAudience | undefined, minRole: string | undefined): CompanionAudience {
  if (audience) return audience;
  return minRole === "child" || minRole === "guest" ? "all" : minRole === "teen" ? "teen" : "adult";
}

export function companionFloor(audience: CompanionAudience): AgeBand {
  return FLOOR[audience];
}

export function companionInfo(id: string): CompanionInfo | null {
  const loaded = loadManifestOnly(id);
  const manifest = getHouseholdCompanion(id) ?? (loaded.ok ? loaded.value : null); // a shipped synth's household copy wins
  if (!manifest || manifest.kind !== "companion" || !manifest.companion) return null;
  const audience = companionAudienceOf(manifest.companion.audience, manifest.min_role);
  return { id, name: manifest.companion.display_name, audience, floor: companionFloor(audience) };
}

export function allCompanions(): CompanionInfo[] {
  return [...listPackageIds()].sort().flatMap((id) => companionInfo(id) ?? []);
}

/** Whether a robot set to `controls` may use a companion whose audience floor is `floor`. */
export function companionFits(controls: AgeBand, floor: AgeBand): boolean {
  return RANK[floor] <= RANK[controls];
}

/** The household's own companions that are ready (a draft is never offered), after the bundled ones. */
function readyHouseholdCompanions(): CompanionInfo[] {
  return listHouseholdCompanionIds().filter((id) => getHouseholdCompanion(id)?.companion?.status === "ready").flatMap((id) => companionInfo(id) ?? []);
}

/** The companions a robot at this level may choose: bundled ones in catalog order, then the household's ready ones. */
export function companionsForControls(controls: AgeBand): CompanionInfo[] {
  const bundled = allCompanions();
  const seen = new Set(bundled.map((persona) => persona.id));
  return [...bundled, ...readyHouseholdCompanions().filter((persona) => !seen.has(persona.id))].filter((persona) => companionFits(controls, persona.floor));
}

export function robotControlsOf(deviceId: string): AgeBand {
  const value = getDeviceSettingValue(deviceId, ROBOT_CONTROLS_KEY);
  return value === "teen" || value === "adult" ? value : "child";
}

/** The robot's assigned companion, or null when none is assigned, the id is unknown, or its audience floor is above the robot's controls. */
export function robotCompanionOf(deviceId: string): CompanionInfo | null {
  const id = getDeviceSettingValue(deviceId, ROBOT_COMPANION_KEY);
  if (typeof id !== "string" || !id) return null; // BOT-LINK-01: an admin may name a person's link (an adult's, or a minor's for their manager); robotLinkChoices checks that at write time
  const persona = companionInfo(id);
  return persona && companionFits(robotControlsOf(deviceId), persona.floor) ? persona : null;
}

// Rule 0: a robot's speech requests (the filler and the reply sentences) carry no speaker evidence, so the band of the speaker of the robot's latest turn is
// remembered here for a few minutes. With none (or an old one) the band is child, which never lets a guise apply.
const RECENT_TURN_BAND_MS = 5 * 60_000;
const recentTurnBand = new Map<string, { band: AgeBand; at: number }>();
export function noteRobotTurnBand(deviceId: string, band: AgeBand, now = Date.now()): void { recentTurnBand.set(deviceId, { band, at: now }); }
const recentTurnSpeaker = new Map<string, { person: string | null; at: number }>();
/** Who the robot's latest turn was with, when that speaker was recognized (null otherwise), so a speech request without evidence speaks in the same companion's voice. */
export function noteRobotTurnSpeaker(deviceId: string, person: string | null, now = Date.now()): void { recentTurnSpeaker.set(deviceId, { person, at: now }); }
export function recentRobotTurnSpeaker(deviceId: string, now = Date.now()): string | null {
  const found = recentTurnSpeaker.get(deviceId);
  return found && now - found.at < RECENT_TURN_BAND_MS ? found.person : null;
}
export function recentRobotTurnBand(deviceId: string, now = Date.now()): AgeBand | null {
  const found = recentTurnBand.get(deviceId);
  return found && now - found.at < RECENT_TURN_BAND_MS ? found.band : null;
}

// synths.ts registers who may see a synth at load (a hook like registerCastSynthGate), so this module and voiceForSpeech never import it (an import cycle crashed module start-up).
let guiseVisible: ((actor: import("@/types").PersonRow, synthId: string) => boolean) | null = null;
export function registerGuiseVisibility(fn: (actor: import("@/types").PersonRow, synthId: string) => boolean): void { guiseVisible = fn; }

// synths.ts registers the one gate (maySeeSynth) for a speaker, so a person's own link and a shared synth are both checked there.
let speakerMaySee: ((actor: import("@/types").PersonRow, id: string) => boolean) | null = null;
export function registerSpeakerVisibility(fn: (actor: import("@/types").PersonRow, id: string) => boolean): void { speakerMaySee = fn; }

/** BOT-SPEAKER-01 (docs/design/bundled-synths-and-bots-2026-12-22.md): a speaker is recognized for companion purposes when the body holds confirmed evidence for them
 * (signed in, or a confirmed voice match): the same evidence that opens their memory on a robot. A face alone or a name alone is not enough. */
export function speakerRecognized(evidence: { person: string | null; level: string } | null | undefined, actor: import("@/types").PersonRow): boolean {
  return !!evidence && evidence.person === actor.id && evidence.level === "confirmed" && actor.role !== "guest";
}

/**
 * The companion a robot speaks as for this speaker, in order: (1) the speaker's own link to the robot's default synth, (2) the speaker's own chosen
 * companion (a link or a synth), (3) the robot's default synth, which is also all a guest or an unrecognized speaker gets. A candidate must be ready,
 * visible to the speaker, and fit the stricter of the speaker's band and the robot's controls. A link is only ever read for its own person.
 */
export function companionForSpeaker(deviceId: string, actor: import("@/types").PersonRow, band: AgeBand, recognized: boolean): CompanionInfo | null {
  const robot = robotCompanionOf(deviceId);
  if (robot && isLinkId(robot.id)) return robot; // the admin's explicit choice of a person's companion wins for everyone; memories open only for that person (getSynth)
  if (!recognized || actor.role === "guest" || !speakerMaySee) return robot;
  const ceiling = stricterBand(band, robotControlsOf(deviceId));
  const usable = (id: unknown): CompanionInfo | null => {
    if (typeof id !== "string" || !id) return null;
    const info = companionInfo(id);
    if (!info || !companionFits(ceiling, info.floor)) return null;
    const status = getHouseholdCompanion(id)?.companion?.status;
    if (status && status !== "ready") return null;
    return speakerMaySee!(actor, id) ? info : null;
  };
  if (robot) { const link = linkOf(actor.id, robot.id); const own = link ? usable(link.id) : null; if (own) return own; }
  const picked = personSettingIsSet(actor, "persona.active_id") ? usable(getPersonSettingValue(actor, "persona.active_id")) : null;
  return picked ?? robot;
}

export interface CompanionLayers { customization: CompanionInfo | null; memory: "speaker-and-household"; synth: CompanionInfo | null; guise: boolean }
/**
 * Companion turns compose three layers: customization (assigned companion settings), memory (the speaker and household),
 * and synth (the selected synth's persona and life). A guise temporarily turns customization off while memory stays on.
 */
export function companionLayersOf(deviceId: string, actor: import("@/types").PersonRow, band: AgeBand, recognized = false): CompanionLayers {
  const assigned = companionForSpeaker(deviceId, actor, band, recognized);
  const id = getDeviceSettingValue(deviceId, ROBOT_GUISE_KEY);
  const synth = typeof id === "string" && id ? companionInfo(id) : null;
  const valid = !!synth && !!guiseVisible && guiseVisible(actor, synth.id) && companionFits(band, synth.floor) && companionFits(robotControlsOf(deviceId), synth.floor);
  return valid && synth ? { customization: null, memory: "speaker-and-household", synth, guise: true }
    : { customization: assigned, memory: "speaker-and-household", synth: assigned, guise: false };
}

/** The band an unknown speaker gets on this robot: the robot's own controls level when a companion is assigned (never the companion's
 * audience), else null (the caller reads child). */
export function robotCompanionBand(deviceId: string | undefined): AgeBand | null {
  return deviceId && robotCompanionOf(deviceId) ? robotControlsOf(deviceId) : null;
}

/** A plain refusal for a write that breaks the pairing rule, or null when it is fine. `controls` and `companionId` are the values
 * the robot would hold after the write. */
export function robotAssignmentProblem(controls: AgeBand, companionId: string): string | null {
  if (!companionId) return null;
  const persona = companionInfo(companionId);
  if (!persona) return "That companion is not installed on this Home. Pick one from the list.";
  if (companionFits(controls, persona.floor)) return null;
  return `${persona.name} is a${persona.floor === "adult" ? "n adult" : " teen"} companion. A robot set to ${controls} controls can use only ${COMPANION_WORD[controls]} companions. Pick another companion, or raise this robot's controls first.`;
}

/** The refusal for a settings write (or a reset, `value` = the key's default) that would leave a robot's controls and companion out of
 * step, or null. Called by the settings routes after the writer is known to be an admin. */
export function robotAssignmentRefusal(deviceId: string, key: string, value: unknown): string | null {
  if (key === ROBOT_COMPANION_KEY) return robotAssignmentProblem(robotControlsOf(deviceId), typeof value === "string" ? value : "");
  if (key === ROBOT_CONTROLS_KEY) {
    const next: AgeBand = value === "teen" || value === "adult" ? value : "child";
    const current = getDeviceSettingValue(deviceId, ROBOT_COMPANION_KEY);
    const problem = robotAssignmentProblem(next, typeof current === "string" ? current : "");
    return problem ? `${problem.replace(/ Pick another companion, or raise this robot's controls first\.$/, "")} Change or clear this robot's companion first.` : null;
  }
  return null;
}
