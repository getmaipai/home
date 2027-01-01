// PLACE-04: what a robot's turn is told about the room it last surveyed. A survey itself is silent: the robot says nothing about a room
// until a person asks or names it (owner, 2026-12-16).
// Everything here lives in this process's memory only (R1): per robot device the current place, and for an unsure survey the match
// still waiting for a person's word. After a restart the current place is read back once from the stored thing records (the place this
// bot's own looks last added to); nothing new is stored for it. The records themselves are lib/placeMemory.ts; nothing in this file is stored or logged but counts and milliseconds.
import { setupI18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { resolveLocale } from "@/lib/locale";
import { notificationLanguage } from "@/lib/i18nServer";
import { speakerAgeBand } from "@/lib/ageBand";
import { nameFor } from "@/lib/placeLabels";
import { createPlace, lastPlaceSeenFrom, listPlaces, recordSighting, renamePlace, robotSourceId, type Survey, type SurveyThing, type SurveyView } from "@/lib/placeMemory";

/** A person's word for a room is capped here, the same cap the scene tool's own labels use. */
export const ROOM_NAME_MAX = 60;
/** An unsure survey is asked about once, for ten minutes, then dropped. */
const PENDING_TTL_MS = 10 * 60_000;
const MAX_ROBOTS = 200;

export interface CurrentPlace {
  placeId: string;
  name: string;
}

export interface PendingQuestion {
  placeId: string | null;
  candidateName: string | null;
  views: SurveyView[];
  things: SurveyThing[];
  seenAgain: number;
  added: number;
  dropped: number;
  expiresAt: number;
}

// Told when a person names a room. A list, not an import: the turn's context reads this file, and lib/placeSurvey.ts reaches face
// recognition, which the picture path must never load (VISION-02c).
export const roomNamedListeners = new Set<(deviceId: string) => void>();
const current = new Map<string, CurrentPlace>();
const questions = new Map<string, PendingQuestion>();
/** A place older than this in the records says nothing about where the bot stands now (a bot that is still there looks around every six hours). */
const RESTORE_MAX_AGE_MS = 24 * 3600_000;
/** Bots whose place was already looked up in the records since this process started: one read each. */
const restoreTried = new Set<string>();
/** Bots standing in a place read back from the records: which way they face has not been checked against the room yet. */
const unchecked = new Set<string>();

/** The English template of every line this module says. An i18n magic comment marks each literal so `lingui extract` sees them. */
const COPY = {
  confirmed: /*i18n*/ { id: "room.answer.confirmed", message: "Done: this is {name}, and I will remember it." },
  matched: /*i18n*/ { id: "room.answer.matched", message: "Done: I kept this as {name}." },
  renamed: /*i18n*/ { id: "room.answer.renamed", message: "Done: this room is called {name} now." },
  denied: /*i18n*/ { id: "room.answer.denied", message: "Done: I am calling this room {name}." },
  no_pending: /*i18n*/ { id: "room.answer.no_pending", message: "There is no room question waiting here, so there is nothing to confirm." },
  no_device: /*i18n*/ { id: "room.answer.no_device", message: "This robot has no device record, so I cannot set a room name for it." },
  household_only: /*i18n*/ { id: "room.answer.household_only", message: "A household member can set the room name on the Places page." },
  need_name: /*i18n*/ { id: "room.answer.need_name", message: "Say a name for the room, up to 60 characters." },
} as const;

type CopyKey = keyof typeof COPY;

/** Hand-written Spanish for the same lines, keyed like COPY. */
const ES: Record<CopyKey, string> = {
  confirmed: "Listo: esta es {name}, y lo voy a recordar.",
  matched: "Listo: lo guardé como {name}.",
  renamed: "Listo: ahora esta habitación se llama {name}.",
  denied: "Listo: le voy a decir a esta habitación {name}.",
  no_pending: "Aquí no hay ninguna pregunta de habitación pendiente, así que no hay nada que confirmar.",
  no_device: "Este robot no tiene registro de dispositivo, así que no puedo ponerle un nombre de habitación.",
  household_only: "Un miembro del hogar puede poner el nombre de la habitación en la página Lugares.",
  need_name: "Di un nombre para la habitación, hasta 60 caracteres.",
};

const instances = new Map<"en" | "es", ReturnType<typeof setupI18n>>();
function instanceFor(lang: "en" | "es") {
  let instance = instances.get(lang);
  if (!instance) {
    instance = setupI18n({ locale: lang, messages: { [lang]: {} } });
    instance.setMessagesCompiler(compileMessage);
    const messages: Record<string, string> = {};
    for (const [key, line] of Object.entries(COPY)) messages[line.id] = lang === "es" ? ES[key as CopyKey] : line.message;
    instance.load(lang, messages);
    instance.activate(lang);
    instances.set(lang, instance);
  }
  return instance;
}

function line(key: CopyKey, values: Record<string, string>, lang: "en" | "es"): string {
  try {
    return instanceFor(lang)._(COPY[key].id, values);
  } catch {
    return COPY[key].message.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
  }
}

/** The language a line is said in: Spanish for a Spanish-speaking adult, English for everyone else (rule 0). */
function langFor(actor: PersonRow | null | undefined, now = new Date()): "en" | "es" {
  return actor && speakerAgeBand(actor, now) === "adult" ? notificationLanguage(resolveLocale(actor)) : "en";
}

/** "The room with the chair" reads as "the room with the chair" inside a sentence. */
function spokenName(name: string): string {
  return name.replace(/^The\b/, "the");
}

function nameOf(placeId: string): string | null {
  return listPlaces().find((place) => place.id === placeId)?.name ?? null;
}

function sweep(now: number): void {
  for (const [deviceId, one] of questions) if (one.expiresAt <= now) questions.delete(deviceId);
}

function remember(deviceId: string, placeId: string, name: string): void {
  if (current.size >= MAX_ROBOTS && !current.has(deviceId)) current.delete(current.keys().next().value!);
  current.set(deviceId, { placeId, name });
}

/** What a restart does: everything in memory is gone, the stored records stay. */
export function __resetRoomsForTests(): void {
  current.clear();
  questions.clear();
  restoreTried.clear();
  unchecked.clear();
}

/** Once per bot per process: the place its own looks last added to, when that was within a day. */
function restore(deviceId: string): CurrentPlace | null {
  if (!deviceId || restoreTried.has(deviceId)) return null;
  if (restoreTried.size >= MAX_ROBOTS) restoreTried.delete(restoreTried.keys().next().value!);
  restoreTried.add(deviceId);
  try {
    const last = lastPlaceSeenFrom(robotSourceId(deviceId));
    const name = last && Date.now() - Date.parse(last.lastSeenAt) <= RESTORE_MAX_AGE_MS ? nameOf(last.placeId) : null;
    if (!last || name === null) return null;
    remember(deviceId, last.placeId, name);
    unchecked.add(deviceId);
    // Counts only, never a name or a label (P2).
    console.info(`[place-room] restored devices=${current.size}`);
    return current.get(deviceId) ?? null;
  } catch { return null; } // a read that fails leaves the bot without a place, as before
}

/** True while this bot's place came back from the records and no look has yet confirmed which way the bot faces in it. */
export function placeUnchecked(deviceId: string): boolean { return unchecked.has(deviceId); }
/** A look matched the room: the bot's bearings are good again. */
export function notePlaceChecked(deviceId: string): void { unchecked.delete(deviceId); }

/** Keep in-memory robot state valid when duplicate place entities are removed. */
export function redirectCurrentPlace(removedId: string, survivorId: string): void {
  const name = nameOf(survivorId) ?? "";
  for (const [deviceId, place] of current) if (place.placeId === removedId) current.set(deviceId, { placeId: survivorId, name });
  for (const [deviceId, pending] of questions) if (pending.placeId === removedId) questions.set(deviceId, { ...pending, placeId: survivorId, candidateName: name || pending.candidateName });
}

/** Where this robot stands now: its last finished survey, or after a restart the place its own looks last added to. Null when neither exists. */
export function currentPlace(deviceId: string): CurrentPlace | null {
  return current.get(deviceId) ?? restore(deviceId);
}

/** The question this robot asked about the spot it was set down on, or null once it is answered or ten minutes have passed. */
export function pendingQuestion(deviceId: string): PendingQuestion | null {
  sweep(Date.now());
  return questions.get(deviceId) ?? null;
}

/** Called by every finished survey: the robot is now in that place, and an unsure verdict leaves one question waiting. */
export function noteFinishedSurvey(input: { deviceId: string; verdict: "known" | "new" | "unsure"; placeId: string | null; placeName: string | null; seenAgain: number; added: number; dropped: number; survey: Survey }): { repeated: boolean } {
  const now = Date.now();
  sweep(now);
  const previous = current.get(input.deviceId) ?? null;
  // A finished survey is newer than anything the records could say.
  restoreTried.add(input.deviceId);
  unchecked.delete(input.deviceId);
  if (input.placeId) remember(input.deviceId, input.placeId, input.placeName ?? "");
  else if (input.verdict === "unsure") current.delete(input.deviceId);
  const repeated = input.verdict === "known" && !!previous && previous.placeId === input.placeId;
  if (input.verdict === "unsure") {
    questions.set(input.deviceId, { placeId: input.placeId, candidateName: input.placeName, views: input.survey.views, things: input.survey.things, seenAgain: input.seenAgain, added: input.added, dropped: input.dropped, expiresAt: now + PENDING_TTL_MS });
  } else questions.delete(input.deviceId);
  // Counts and milliseconds only, never a name or a label (P2).
  console.info(`[place-room] devices=${current.size} pending=${questions.size} ms=${Date.now() - now}`);
  return { repeated };
}

/** One line for a robot turn: where it stands, or what it asked while a question waits. Room name only (P5). */
export function roomCueLine(deviceId: string): string | null {
  if (!deviceId) return null;
  sweep(Date.now());
  const pending = questions.get(deviceId);
  if (pending) {
    const name = pending.candidateName ?? (pending.placeId ? nameOf(pending.placeId) : null);
    if (name) return `Room: this may be ${spokenName(name)}, not confirmed. Do not bring it up. If the person asks or says what room this is, answer and use the scene tool with action room_confirm, room_deny or room_name.`;
  }
  const place = currentPlace(deviceId);
  return place?.name ? `Room: you are in ${spokenName(place.name)}. Say so only if asked.` : null;
}

/** A name a person gave: trimmed, capped, without control characters or brackets. Null when nothing is left. */
export function cleanRoomName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>\[\]{}|]/g, " ").replace(/\s+/g, " ").trim().slice(0, ROOM_NAME_MAX).trim();
  return clean || null;
}

/** The person said yes: the survey becomes a sighting of the candidate place, and the question is done. */
export function confirmPendingRoom(input: { deviceId?: string | null; actor?: PersonRow | null; now?: string }): { text: string } {
  const lang = langFor(input.actor);
  // No robot means nothing to confirm about.
  if (!input.deviceId) return { text: line("no_device", {}, lang) };
  const pending = pendingQuestion(input.deviceId);
  if (!pending || !pending.placeId) return { text: line("no_pending", {}, lang) };
  const now = input.now ?? new Date().toISOString();
  recordSighting(pending.placeId, { views: pending.views, things: pending.things }, now);
  remember(input.deviceId, pending.placeId, nameOf(pending.placeId) ?? pending.candidateName ?? "");
  questions.delete(input.deviceId);
  return { text: line("confirmed", { name: spokenName(pending.candidateName ?? nameOf(pending.placeId) ?? "") }, lang) };
}

/** The person gave a name: an existing place with that name takes the sighting, otherwise a new place is made under it. */
export function namePendingRoom(input: { deviceId?: string | null; actor?: PersonRow | null; name: unknown; now?: string }): { text: string } {
  const lang = langFor(input.actor);
  const name = cleanRoomName(input.name);
  if (!name) return { text: line("need_name", {}, lang) };
  const now = input.now ?? new Date().toISOString();
  const deviceId = input.deviceId ?? "";
  for (const listener of roomNamedListeners) listener(deviceId);
  const pending = pendingQuestion(deviceId);
  const sameName = listPlaces().find((place) => place.name.trim().toLowerCase() === name.toLowerCase());
  if (sameName) {
    if (pending) recordSighting(sameName.id, { views: pending.views, things: pending.things }, now);
    remember(deviceId, sameName.id, sameName.name);
    questions.delete(deviceId);
    return { text: line("matched", { name: spokenName(sameName.name) }, lang) };
  }
  if (pending) {
    const id = createPlace({ name, views: pending.views, things: pending.things, now });
    renamePlace(id, name);
    remember(deviceId, id, name);
    questions.delete(deviceId);
    return { text: line("renamed", { name: spokenName(name) }, lang) };
  }
  const place = current.get(deviceId);
  if (!place) return { text: line("no_device", {}, lang) };
  // With no question waiting, renaming the room it stands in is an owner's or an admin's call.
  if (input.actor?.role !== "owner" && input.actor?.role !== "admin") return { text: line("household_only", {}, lang) };
  renamePlace(place.placeId, name);
  remember(deviceId, place.placeId, name);
  return { text: line("renamed", { name: spokenName(name) }, lang) };
}

/** The person said no: the spot gets its own place, named from the things that make it its own. */
export function denyPendingRoom(input: { deviceId?: string | null; actor?: PersonRow | null; now?: string }): { text: string } {
  const lang = langFor(input.actor);
  if (!input.deviceId) return { text: line("no_device", {}, lang) };
  const pending = pendingQuestion(input.deviceId);
  if (!pending) return { text: line("no_pending", {}, lang) };
  const now = input.now ?? new Date().toISOString();
  const name = nameFor(pending.things);
  const id = createPlace({ name, views: pending.views, things: pending.things, now });
  remember(input.deviceId, id, nameOf(id) ?? name);
  questions.delete(input.deviceId);
  return { text: line("denied", { name: spokenName(nameOf(id) ?? name) }, lang) };
}

/** Forgetting a place clears the robots that still point at it, so their cue and question do not name a deleted place. */
export function forgetPlaceMemory(placeId: string): void {
  for (const [deviceId, place] of current) if (place.placeId === placeId) { current.delete(deviceId); unchecked.delete(deviceId); }
  for (const [deviceId, pending] of questions) if (pending.placeId === placeId) questions.delete(deviceId);
}

/** Every place is gone: nothing points anywhere any more. */
export function forgetAllPlaceMemory(): void {
  current.clear();
  unchecked.clear();
  questions.clear();
}
