import type { PersonRow } from "@/types";
import { getDeviceSettingValue, getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { getDeviceById } from "@/lib/devices";
import { mayUseClipVoices } from "@/lib/access";
import { companionLayersOf, recentRobotTurnBand } from "@/lib/robotCompanion";
import { getHouseholdCompanion, linkBaseId } from "@/lib/householdCompanions";
import { VOICE_ENGINE_DEFAULT, VOICE_PRESET_NAMES } from "@/settings/voiceKeys";
import { getOfferedVoices, peekOfferedVoices, voiceMatchesLanguage, voiceMatchesStored, voicePresetName } from "@/lib/voiceResolve";
import { companionVoiceKey } from "@/settings/companionVoiceKeys";
import type { AgeBand } from "@/lib/ageBand";

/** PERCEPT-14: the voice for a household language when nobody chose one. `id` is how the Stack lists it, `url` what its engine is asked for. */
export const LANGUAGE_VOICES: Record<string, { id: string; url: string }> = {
  es: { id: "pocket-tts-voice-es-alba", url: "es/alba" },
  pt: { id: "pocket-tts-voice-pt-alba", url: "pt/alba" },
};

/** The installed voice for the household's language, or undefined: an English home, or the voice is not downloaded. */
function languageVoice(spoken?: string): string | undefined {
  const wanted = LANGUAGE_VOICES[(spoken ?? String(getHouseholdSettingValue("household.locale") ?? "")).split("-")[0] ?? ""];
  if (!wanted) return undefined;
  const offered = peekOfferedVoices();
  if (!offered) void getOfferedVoices();    // nothing read yet: this sentence speaks the default, the next one knows
  return offered?.some((voice) => voice.id === wanted.id) ? wanted.url : undefined;
}

export function isPresetVoice(id: string): boolean {
  return id === VOICE_ENGINE_DEFAULT || VOICE_PRESET_NAMES.some((name) => id === name || voicePresetName(id) === name);
}

/** Whether the voice this person would hear from a companion can speak `language`. Unknown (no voice list, a voice not on it) is true: no warning. */
export function voiceSpeaks(actor: PersonRow, companionVoice: string | undefined, language: string): boolean {
  const primary = language.split("-")[0]!;
  if (primary === "en") return true;
  const offered = peekOfferedVoices();
  if (!offered) return true;
  const voice = voiceForSpeech({ actor, ...(companionVoice ? { companionVoice } : {}), spoken: language });
  if (voice === LANGUAGE_VOICES[primary]?.url) return true;
  if (voice === VOICE_ENGINE_DEFAULT) return false;
  const hit = offered.find((candidate) => voiceMatchesStored(candidate.id, voice));
  return hit ? voiceMatchesLanguage(language, hit.language) : true;
}

/** The voice a synth or companion has chosen for itself: the household voice setting first, then the voice in its own details; undefined when it has none. */
export function companionOwnVoice(id: string): string | undefined {
  const value = getHouseholdSettingValue(companionVoiceKey(id));
  if (typeof value === "string" && value && value !== VOICE_ENGINE_DEFAULT) return value;
  // LINK-01: a link with no voice of its own speaks in the synth's voice, live.
  const baseId = linkBaseId(id);
  if (baseId && !getHouseholdCompanion(id)?.companion?.voice_id) return companionOwnVoice(baseId);
  const own = getHouseholdCompanion(id)?.companion?.voice_id;
  return typeof own === "string" && own && own !== VOICE_ENGINE_DEFAULT ? own : undefined;
}

/** Who a robot's voice comes from: the robot's own saved voice, its companion (or guise), or Home's default. The one definition speech and the device routes share. */
export type RobotVoicePick = { voice: string; source: "robot" | "companion" | "home"; companionId?: string };

export function robotVoicePick(input: { actor: PersonRow; deviceId: string; companionVoice?: string; band?: AgeBand }): RobotVoicePick {
  // The most specific choice wins: the robot's own voice, then its companion's voice (a household setting, one per companion, else the voice in
  // the companion's own details), then Home's default. A robot with a companion that has no voice of its own speaks Home's default voice, not its person's.
  const robotVoice = getDeviceSettingValue(input.deviceId, "robot.voice.id");
  // Layers (robotCompanion.ts companionLayersOf): a guise is the synth layer without the customization layer, so its voice outranks the robot's own.
  // When the guise does not apply to this speaker, the layers are the assigned companion's and the order above holds.
  const layers = companionLayersOf(input.deviceId, input.actor, input.band ?? recentRobotTurnBand(input.deviceId) ?? "child");
  const guiseSynth = layers.guise ? layers.synth : null;
  const ofCompanion = (id: string, voice: string | undefined): RobotVoicePick => ({ voice: voice ?? VOICE_ENGINE_DEFAULT, source: voice && voice !== VOICE_ENGINE_DEFAULT ? "companion" : "home", companionId: id });
  if (guiseSynth) return ofCompanion(guiseSynth.id, companionOwnVoice(guiseSynth.id));
  if (typeof robotVoice === "string" && robotVoice !== VOICE_ENGINE_DEFAULT) return { voice: robotVoice, source: "robot" };
  if (layers.customization) return ofCompanion(layers.customization.id, input.companionVoice ?? companionOwnVoice(layers.customization.id));
  return { voice: VOICE_ENGINE_DEFAULT, source: "home" };
}

/** What Settings, Devices says a robot speaks with: the pick above, with a no-voice result reading as Home's voice, exactly as speech resolves it. */
export function robotSpeaking(actor: PersonRow, deviceId: string, band?: AgeBand): { voice_id: string; source: "robot" | "companion" | "home"; companion_id?: string } {
  const pick = robotVoicePick({ actor, deviceId, ...(band ? { band } : {}) });
  const home = String(getHouseholdSettingValue("tts.home_voice") ?? VOICE_ENGINE_DEFAULT);
  return { voice_id: pick.voice === VOICE_ENGINE_DEFAULT ? (home === VOICE_ENGINE_DEFAULT ? "default" : home) : pick.voice, source: pick.source, ...(pick.companionId ? { companion_id: pick.companionId } : {}) };
}

export function voiceForSpeech(input: { actor: PersonRow; deviceId?: string; companionVoice?: string; band?: AgeBand; spoken?: string }): string {
  const personVoice = String(getPersonSettingValue(input.actor, "tts.voice_id") ?? VOICE_ENGINE_DEFAULT);
  let selected = input.companionVoice ?? personVoice;
  if (input.deviceId && getDeviceById(input.deviceId)?.kind === "robot") {
    const pick = robotVoicePick({ actor: input.actor, deviceId: input.deviceId, ...(input.companionVoice ? { companionVoice: input.companionVoice } : {}), ...(input.band ? { band: input.band } : {}) });
    // No robot voice and no companion: the person's voice, as before. Any other pick (a companion with no voice reads as the engine default) is the pick.
    if (pick.source !== "home" || pick.companionId) selected = pick.voice;
  }
  // Nobody (companion, robot or person) chose a voice: Home's default voice, which is the engine's own voice until an admin picks one.
  if (selected === VOICE_ENGINE_DEFAULT) selected = String(getHouseholdSettingValue("tts.home_voice") ?? VOICE_ENGINE_DEFAULT);
  // AUDIO-PARITY-01 V4 (owner-approved 2026-11-05): a voice made from a clip is spoken in every band, a minor's robot included, under the same
  // text floors as every voice. A guest speaks a preset or the engine default only (no clip voice in a guest session).
  if (!mayUseClipVoices(input.actor) && !isPresetVoice(selected)) selected = isPresetVoice(personVoice) ? personVoice : VOICE_ENGINE_DEFAULT;
  // A preset of the engine, so every band and a guest may hear it; anything anyone chose still wins.
  return selected === VOICE_ENGINE_DEFAULT ? (languageVoice(input.spoken) ?? selected) : selected;
}
