import { field, type Field, type MediaBrief } from "./schema";
import type { SceneFacts } from "../detailAuto";
import { inferScene } from "../detailAuto";
import type { ChipKey, Thinness } from "./thinness";

export interface DefaultPrefs { look?: string | null; pace?: "slow" | "normal" | "quick" | null; place?: string | null; neverMusic?: boolean }
export interface DefaultCast { id: string; name: string; look: string; age_band: "child" | "teen" | "adult" | "unknown" }
export interface DefaultsContext {
  thin: Thinness;
  chips?: Partial<Record<ChipKey, string>>;
  cast?: readonly DefaultCast[];
  prefs?: DefaultPrefs;
  details?: readonly { group: string; label: string; prompt: string }[];
  scene?: Partial<SceneFacts>;
}

type Place = { words: readonly string[]; indoors: boolean; source?: string; ambience?: string; avoidIf?: readonly string[]; alt?: string };
const PLACES: readonly Place[] = [
  { words: ["kitchen"], indoors: true, source: "a window", ambience: "a low refrigerator hum" },
  { words: ["bakery"], indoors: true, source: "the front window", ambience: "soft room tone" },
  { words: ["street"], indoors: false, source: "a street lamp", ambience: "distant traffic", avoidIf: ["car", "cars", "traffic", "vehicle", "vehicles", "truck", "trucks"], alt: "a faint night breeze" },
  { words: ["beach"], indoors: false, source: "the low sun", ambience: "soft waves" },
  { words: ["forest"], indoors: false, ambience: "birdsong and rustling leaves" },
  { words: ["park"], indoors: false, ambience: "a light breeze" },
  { words: ["bedroom"], indoors: true, ambience: "soft room tone" },
  { words: ["office"], indoors: true, ambience: "soft room tone" },
  { words: ["cafe", "café"], indoors: true, ambience: "soft room tone" },
  { words: ["living room", "sofa", "couch"], indoors: true, ambience: "soft room tone" },
  { words: ["city"], indoors: false, ambience: "distant traffic" },
  { words: ["shed"], indoors: true, ambience: "soft room tone" },
];

function outsideQuotedWords(words: string): string {
  return words.replace(/("[^"\n]*"|“[^”\n]*”|«[^»\n]*»|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’)/gu, " ");
}
function matchingPlace(words: string): Place | undefined {
  const text = outsideQuotedWords(words).toLocaleLowerCase("und");
  const matches: { place: Place; index: number }[] = [];
  for (const place of PLACES) for (const word of place.words) {
    const match = new RegExp(`(?:^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}(?=$|[^\\p{L}])`, "u").exec(text);
    if (match) matches.push({ place, index: (match.index ?? 0) + match[0].length - word.length });
  }
  return matches.sort((a, b) => a.index - b.index)[0]?.place;
}
function addLog(brief: MediaBrief, aspect: string, value: string, source: Field["source"], reason: string): void {
  if (!brief.inferred.some(item => item.aspect === aspect && item.value === value && item.source === source)) {
    brief.inferred.push({ aspect, value, source, reason });
  }
}
function setField(brief: MediaBrief, aspect: string, current: Field | null, value: string, source: Field["source"], reason: string, locked = false): Field {
  if (current) return current;
  const result = field(value.slice(0, 300), source, locked);
  addLog(brief, aspect, result.value, source, reason);
  return result;
}
function fieldValue(brief: MediaBrief, aspect: string, value: string, source: Field["source"], reason: string): void {
  addLog(brief, aspect, value, source, reason);
}

export function applyDefaults(input: MediaBrief, ctx: DefaultsContext): MediaBrief {
  const brief: MediaBrief = structuredClone(input);
  const words = outsideQuotedWords(brief.verbatim.words);
  const lower = words.toLocaleLowerCase("und");
  const place = matchingPlace(words);
  const preferencePlace = ctx.prefs?.place?.trim() || "";
  const placeName = place?.words[0] ?? (preferencePlace || undefined);
  const placeReason = placeName ? `Chosen because the scene is a ${placeName}.` : "Taken from your place preference.";
  if (!brief.setting.place && placeName) {
    brief.setting.place = setField(brief, "setting.place", null, placeName, place ? "default" : "preference", placeReason);
  }

  const chipMap: Partial<Record<ChipKey, [string, Field | null, (value: Field) => void]>> = {
    light: ["light.source", brief.light.source, value => { brief.light.source = value; }],
    framing: ["camera.framing", brief.camera.framing, value => { brief.camera.framing = value; }],
    camera: ["camera.move", brief.camera.move, value => { brief.camera.move = value; }],
    lens: ["camera.lens_feel", brief.camera.lens_feel, value => { brief.camera.lens_feel = value; }],
    look: ["look.style", brief.look.style, value => { brief.look.style = value; }],
    grade: ["look.grade", brief.look.grade, value => { brief.look.grade = value; }],
    film_stock: ["look.references", brief.look.references[0] ?? null, value => { brief.look.references[0] = value; }],
    atmosphere: ["setting.weather_air", brief.setting.weather_air, value => { brief.setting.weather_air = value; }],
  };
  for (const [key, value] of Object.entries(ctx.chips ?? {}) as [ChipKey, string | undefined][]) {
    const mapping = chipMap[key];
    if (!mapping || !value?.trim()) continue;
    const [aspect, current, assign] = mapping;
    if (current) {
      if (current.source === "chip" && current.value === value) continue;
      continue;
    }
    const chipField = field(value, "chip", true);
    assign(chipField);
    addLog(brief, aspect, chipField.value, "chip", `Taken from your ${key.replace("_", " ")} choice.`);
  }

  for (const chosen of ctx.cast ?? []) {
    const index = brief.subject.people.findIndex(person => person.cast_id === chosen.id || person.name === chosen.name);
    const member = { name: index >= 0 ? brief.subject.people[index]!.name : chosen.name, cast_id: chosen.id, look: chosen.look, age_band: chosen.age_band };
    if (index < 0) {
      brief.subject.people.push(member);
      fieldValue(brief, `subject.people.${brief.subject.people.length - 1}`, chosen.look, "default", `Copied the saved look for ${chosen.name}.`);
    } else if (brief.subject.people[index]!.look !== chosen.look || brief.subject.people[index]!.cast_id !== chosen.id || brief.subject.people[index]!.age_band !== chosen.age_band) {
      brief.subject.people[index] = member;
      fieldValue(brief, `subject.people.${index}`, chosen.look, "default", `Copied the saved look for ${chosen.name}.`);
    }
  }

  if (place) {
    const night = ctx.scene?.night ?? inferScene(words).night;
    const exclusionText = brief.verbatim.exclusions.join(" ").toLocaleLowerCase("und");
    const excluded = place.avoidIf?.some(term => exclusionText.includes(term));
    const source = place.source ?? undefined;
    if (ctx.thin.missing.includes("light")) {
      if (source) brief.light.source = setField(brief, "light.source", brief.light.source, source, "default", `Chosen because the scene is a ${place.words[0]}.`);
      brief.light.direction = setField(brief, "light.direction", brief.light.direction, "from one side", "default", `Chosen because the scene is a ${place.words[0]}.`);
      brief.light.quality = setField(brief, "light.quality", brief.light.quality, "soft", "default", `Chosen because the scene is a ${place.words[0]}.`);
      brief.light.warmth = setField(brief, "light.warmth", brief.light.warmth, "warm", "default", `Chosen because the scene is a ${place.words[0]}.`);
    }
    const ambience = excluded ? place.alt : night && !place.indoors ? "a quiet night breeze" : place.ambience ?? (place.indoors ? "soft room tone" : "a light breeze");
    if (ambience && ctx.thin.missing.includes("sound")) brief.sound.ambience = setField(brief, "sound.ambience", brief.sound.ambience, ambience, "default", `Chosen because the scene is a ${place.words[0]}.`);
    if (night) brief.setting.time_of_day = setField(brief, "setting.time_of_day", brief.setting.time_of_day, "night", "default", "Chosen because the scene is at night.");
  }

  const cameraChip = Boolean(ctx.chips?.camera || ctx.chips?.framing);
  if (!ctx.thin.filled.includes("camera") && !cameraChip) {
    const move = /\b(?:calm|cozy|quiet|peaceful)\b/iu.test(lower) ? "slow push-in"
      : /\b(?:tense|angry|argu\w*|chase)\b/iu.test(lower) ? "handheld" : "static";
    const framing = brief.sound.speech !== "none" || /\b(?:talk|speak|say|argu)\w*\b/iu.test(lower) ? "medium close-up"
      : place ? "wide shot" : "medium shot";
    const reason = "Chosen to fit the scene.";
    brief.camera.framing = setField(brief, "camera.framing", brief.camera.framing, framing, "default", reason);
    brief.camera.angle = setField(brief, "camera.angle", brief.camera.angle, "eye level", "default", reason);
    brief.camera.move = setField(brief, "camera.move", brief.camera.move, move, "default", reason);
  }

  if (!brief.look.style && (!ctx.thin.filled.includes("style") || Boolean(ctx.prefs?.look?.trim())) && !ctx.chips?.look?.trim()) {
    if (ctx.prefs?.look?.trim()) brief.look.style = setField(brief, "look.style", null, ctx.prefs.look.trim(), "preference", "Taken from your look preference.");
    else if (!ctx.thin.filled.includes("style") && brief.constraints.lane === "child") brief.look.style = setField(brief, "look.style", null, "cartoon", "default", "Chosen to match the child lane.", true);
    else if (/\b(?:person|woman|man|girl|boy|child|people|dog|cat|bird|horse|rabbit|animal|kitchen|bakery|street|beach|forest|park|bedroom|office|cafe|city|shed)\b/iu.test(lower)) {
      brief.look.style = setField(brief, "look.style", null, "photographic", "default", "Chosen because the words name a person, animal, or place.");
    }
  }

  const pacePreference = ctx.prefs?.pace;
  if (pacePreference && brief.action.steps.length) {
    brief.action.steps = brief.action.steps.map((step, index) => {
      if (step.pace === pacePreference) return step;
      fieldValue(brief, `action.steps.${index}.pace`, pacePreference, "preference", "Taken from your pace preference.");
      return { ...step, pace: pacePreference };
    });
  }
  if (ctx.prefs?.neverMusic) fieldValue(brief, "sound.music", "none", "preference", "music: none, because you asked for no added music");

  for (const detail of ctx.details ?? []) {
    const value = detail.prompt.trim().slice(0, 300);
    if (!value) continue;
    const reason = `Added from the ${detail.label} detail.`;
    switch (detail.group) {
      case "light": brief.light.quality = setField(brief, "light.quality", brief.light.quality, value, "default", reason); break;
      case "time_of_day": brief.setting.time_of_day = setField(brief, "setting.time_of_day", brief.setting.time_of_day, value, "default", reason); break;
      case "air": brief.setting.weather_air = setField(brief, "setting.weather_air", brief.setting.weather_air, value, "default", reason); break;
      case "atmosphere": brief.mood.mood = setField(brief, "mood.mood", brief.mood.mood, value, "default", reason); break;
      case "depth": brief.camera.lens_feel = setField(brief, "camera.lens_feel", brief.camera.lens_feel, value, "default", reason); break;
      default:
        if (brief.look.references.length < 3) {
          const item = field(value, "default");
          brief.look.references.push(item);
          addLog(brief, `look.references.${brief.look.references.length - 1}`, item.value, "default", reason);
        }
    }
  }
  return brief;
}

function quoteSpeaker(brief: MediaBrief, quote: string): string {
  const words = brief.verbatim.words;
  const quoteAt = words.indexOf(quote);
  const sentenceStart = Math.max(words.lastIndexOf(".", quoteAt), words.lastIndexOf("!", quoteAt), words.lastIndexOf("?", quoteAt)) + 1;
  const prefix = words.slice(sentenceStart, quoteAt < 0 ? words.length : quoteAt);
  const seen: { name: string; index: number }[] = [];
  for (const name of brief.verbatim.names) {
    const index = prefix.toLocaleLowerCase("und").lastIndexOf(name.toLocaleLowerCase("und"));
    if (index >= 0) seen.push({ name, index });
  }
  return seen.sort((a, b) => b.index - a.index)[0]?.name ?? brief.verbatim.names[0] ?? "the speaker";
}

export function attributeDialogue(input: MediaBrief): MediaBrief {
  if (input.dialogue.length === input.verbatim.quotes.length && input.dialogue.every((line, index) => line.text === input.verbatim.quotes[index] && line.speaker !== "" && line.delivery !== null)) return structuredClone(input);
  const brief: MediaBrief = structuredClone(input);
  const words = outsideQuotedWords(brief.verbatim.words).toLocaleLowerCase("und");
  const delivery = /\b(?:calm|cozy|quiet)\b/iu.test(words) ? "quietly" : /\b(?:tense|angry)\b/iu.test(words) ? "sharply" : "naturally";
  brief.dialogue = brief.verbatim.quotes.slice(0, 12).map((text, order) => ({
    speaker: quoteSpeaker(brief, text), text, language: brief.verbatim.language,
    delivery: field(delivery, "default"), order,
  }));
  for (const line of brief.dialogue) addLog(brief, `dialogue.${line.order}.delivery`, line.delivery!.value, "default", "Chosen to fit the mood of the words.");
  return brief;
}
