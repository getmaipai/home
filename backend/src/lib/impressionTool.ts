import type { PersonRow } from "@/types";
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
import { startImpression, stopImpression, styleImpressionBrief, synthImpressionBrief } from "@/lib/impressionState";

export const IMPRESSION_UNKNOWN_LINE = "That synth could not be found. Check its ID and try again.";
const FAMILY_LINE = "I will not pretend to be someone in this home, but I can do a silly voice or a made-up character instead.";
const REAL_PERSON_LINE = "I can do a made-up character or an animal instead. Who would you like?";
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
export async function runImpressionTool(input: { actor: PersonRow; args: Record<string, unknown>; deviceId?: string; band: AgeBand; identified?: boolean; conversationId?: string }): Promise<string> {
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
  const requested = synthArg || subjectArg;
  if (!requested) return IMPRESSION_UNKNOWN_LINE;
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
  if (!input.conversationId || !subjectArg && synthArg.length === 0) return IMPRESSION_UNKNOWN_LINE;
  const kind = input.args.kind === "character" ? "character" : "person";
  if (kind === "person" && householdMemberNamed(requested)) return FAMILY_LINE;
  // A teen or a child gets no real person outside the household or a public figure (SAFETY.md, real people); a made-up character is fine.
  if (kind === "person" && input.band !== "adult") return REAL_PERSON_LINE;
  startImpression(input.conversationId, { synthId: null, subject: requested.slice(0, 120), kind });
  return `Impression started. ${styleImpressionBrief(requested.slice(0, 120))}`;
}
