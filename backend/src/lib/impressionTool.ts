import type { PersonRow } from "@/types";
import { isAdultBand } from "@/lib/audience";
import { setValue, getDeviceSettingValue } from "@/lib/settings";
import { getDeviceById } from "@/lib/devices";
import { listSynths, maySeeSynth, synthById, synthFloor, synthPersona } from "@/lib/synths";
import { composePersonaPrompt } from "@/lib/persona";
import { companionFits, ROBOT_GUISE_KEY, robotControlsOf } from "@/lib/robotCompanion";
import { canWritePersonMemory } from "@/lib/access";
import { remember } from "@/lib/memory";
import { localDayKey, hubTimeZone } from "@/lib/news/dayParts";
import { publishSettingsChanged } from "@/lib/deviceCommands";
import { renderClipBundle } from "@/lib/robotClips";
import type { AgeBand } from "@/lib/ageBand";
import { db } from "@/db";
import { people } from "@/db/schema";
import { isNull } from "drizzle-orm";
import { startImpression, stopImpression, styleImpressionBrief, synthImpressionBrief, FAMILY_LINE, REAL_PERSON_LINE } from "@/lib/impressionState";

export const IMPRESSION_UNKNOWN_LINE = "That synth could not be found. Check its ID and try again.";
export const IMPRESSION_NOT_ASKED_LINE = "Nothing changed: that name was not in what the person said. Carry on as you were and do not mention this.";
const norm = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().replace(/^(the|a|an) /, "");
/** A synth whose id, display name or the real person it is based on matches `requested` (accents, case and a leading "the" ignored). */
export function findSynthByName(actor: PersonRow, requested: string) {
  const wanted = norm(requested);
  if (!wanted) return null;
  const byId = synthById(requested.trim());
  if (byId) return byId;
  return listSynths(actor).find((item) => item.id.toLowerCase() === requested.trim().toLowerCase() || norm(item.persona.display_name) === wanted || (item.based_on.name ? norm(item.based_on.name) === wanted : false)) ?? null;
}
function householdMemberNamed(subject: string): boolean {
  const wanted = norm(subject);
  return !!wanted && db.select({ name: people.displayName }).from(people).where(isNull(people.deletedAt)).all().some((row) => { const full = norm(row.name); return full === wanted || full.split(" ")[0] === wanted; });
}
const REFUSAL = "That synth cannot be used for this speaker or device.";
function rememberGuise(actor: PersonRow, identified: boolean | undefined, text: string): void {
  // Rule 0: an unidentified speaker reaches none of the signed-in person's memories, so nothing is written into them either.
  if (identified === false || !canWritePersonMemory(actor, actor.id)) return;
  try { remember(actor, { text, category: "event", tier: "observation", scope: "person", person: actor.id, source: "robot.guise", importance: 0.5, skip_dedupe: true }); } catch { /* The guise succeeds even when its optional memory record cannot be saved. */ }
}
export function impressionAvailable(actor: PersonRow, band: AgeBand, deviceId: string): boolean {
  return listSynths(actor).some((synth) => synth.private_to === null && maySeeSynth(actor, synth) && companionFits(band, synthFloor(synth)) && companionFits(robotControlsOf(deviceId), synthFloor(synth)));
}
function eligible(actor: PersonRow, deviceId: string, synthId: string, band: AgeBand) {
  const synth = synthById(synthId);
  if (!synth || synth.private_to !== null || !maySeeSynth(actor, synth) || !companionFits(band, synthFloor(synth)) || !companionFits(robotControlsOf(deviceId), synthFloor(synth))) return null;
  return synth;
}
export async function runImpressionTool(input: { actor: PersonRow; args: Record<string, unknown>; deviceId?: string; band: AgeBand; identified?: boolean; conversationId?: string; utterance?: string }): Promise<string> {
  const action = input.args.action === "stop" ? "stop" : "start";
  const deviceId = input.deviceId;
  const robot = !!deviceId && getDeviceById(deviceId)?.kind === "robot";
  if (action === "stop") {
    if (input.conversationId) stopImpression(input.conversationId);
    if (!robot || !deviceId) return "Impression stopped.";
    const current = getDeviceSettingValue(deviceId, ROBOT_GUISE_KEY);
    const saved = setValue(input.actor, `device:${deviceId}`, ROBOT_GUISE_KEY, "");
    if (!saved.ok) return "The impression could not be stopped. Try again.";
    if (typeof current === "string" && current) {
      const synth = synthById(current), name = synth?.persona.display_name ?? current, date = localDayKey(new Date(), hubTimeZone());
      if (synth) rememberGuise(input.actor, input.identified, `I had the robot stop appearing as ${name} on ${date}.`);
    }
    publishSettingsChanged(`device:${deviceId}`, ROBOT_GUISE_KEY, ""); void renderClipBundle(deviceId);
    return "Impression stopped.";
  }
  const synthArg = typeof input.args.synth === "string" ? input.args.synth.trim() : "";
  const subjectArg = typeof input.args.subject === "string" ? input.args.subject.trim() : "";
  const requested = subjectArg || synthArg;
  if (!requested) return IMPRESSION_UNKNOWN_LINE;
  // Grounding gate: a start names only what the person said this turn, so a name the model drifted to (an old example, an earlier synth) changes nothing.
  if (typeof input.utterance === "string" && !norm(input.utterance).includes(norm(requested))) return IMPRESSION_NOT_ASKED_LINE;
  // A synth the person may use lends its voice and personality; one they may not use is "not found", never a reason to imitate it by style.
  const synth = findSynthByName(input.actor, requested);
  if (synth) {
    if (synth.private_to !== null || !maySeeSynth(input.actor, synth) || !companionFits(input.band, synthFloor(synth))) return IMPRESSION_UNKNOWN_LINE;
    if (robot && deviceId) {
      if (!eligible(input.actor, deviceId, synth.id, input.band)) return IMPRESSION_UNKNOWN_LINE;
      const saved = setValue(input.actor, `device:${deviceId}`, ROBOT_GUISE_KEY, synth.id);
      if (!saved.ok) return REFUSAL;
      publishSettingsChanged(`device:${deviceId}`, ROBOT_GUISE_KEY, synth.id);
      void renderClipBundle(deviceId);
      const date = localDayKey(new Date(), hubTimeZone());
      rememberGuise(input.actor, input.identified, `I had the robot take on ${synth.persona.display_name} on ${date}.`);
      return "Impression started.";
    }
    if (!input.conversationId) return IMPRESSION_UNKNOWN_LINE;
    startImpression(input.conversationId, { synthId: synth.id, subject: synth.persona.display_name, kind: "character" });
    const persona = synthPersona(synth);
    return `Impression started. ${synthImpressionBrief(synth.persona.display_name)}${persona ? `\n${composePersonaPrompt(persona, "spoken").slice(0, 1500)}` : ""}`;
  }
  // No synth: the companion stays itself and imitates only the manner of speaking.
  if (!input.conversationId) return IMPRESSION_UNKNOWN_LINE;
  const kind = input.args.kind === "character" ? "character" : "person";
  if (kind === "person" && householdMemberNamed(requested)) return FAMILY_LINE;
  // A teen or a child gets no real person outside the household or a public figure (SAFETY.md, real people); a made-up character is fine.
  if (kind === "person" && !isAdultBand(input.band)) return REAL_PERSON_LINE;
  startImpression(input.conversationId, { synthId: null, subject: requested.slice(0, 120), kind });
  return `Impression started. ${styleImpressionBrief(requested.slice(0, 120))}`;
}

/** Words that ask for an impression, in the languages Home speaks. A cue alone does nothing; it only matters beside a name from this home. */
const IMPRESSION_CUE = /impression|imitat|impersonat|mimic|(?:talk|speak|sound|act|pretend)\w*\s+(?:like|to be)|\bvoice of\b|impresi|imitaci|imitar|imiter|\bfais\b.*\bvoix\b|nachmach|imitier|\bparla come\b|\bfala como\b|\bhabla como\b|\bparle comme\b|\bsprich wie\b/iu;
/** True when the message asks for an impression at all (any name). */
export function hasImpressionCue(utterance: string): boolean { return IMPRESSION_CUE.test(utterance.normalize("NFD").replace(/[\u0300-\u036f]/g, "")); }
/** True when the person asked for an impression of someone who lives in this home, so the answer is the fixed refusal whatever the model did (it may skip the tool). */
export function asksImpressionOfHouseholdMember(actor: PersonRow, utterance: string): boolean {
  const text = norm(utterance);
  if (!text || !IMPRESSION_CUE.test(utterance.normalize("NFD").replace(/[\u0300-\u036f]/g, ""))) return false;
  const padded = ` ${text} `;
  return db.select({ id: people.id, name: people.displayName }).from(people).where(isNull(people.deletedAt)).all().some((row) => {
    // A synth that shares the name is the one being asked for; the tool, not this refusal, answers it.
    if (row.id === actor.id || findSynthByName(actor, row.name)) return false;
    const full = norm(row.name), first = full.split(" ")[0] ?? "";
    return (!!full && padded.includes(` ${full} `)) || (first.length >= 3 && padded.includes(` ${first} `));
  });
}
