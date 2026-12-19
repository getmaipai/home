// Picture identification in chat: one uploaded picture becomes either a remembered thing or a plain "I do not recognise it". The picture is turned
// into one JPEG (longest side 1280) and sent to the Stack twice over: once for its fingerprint, once for the words on it. What Home keeps is the
// kind, the fingerprint and where it came from; the picture itself is dropped when the call returns. Read screen text is evidence for the loop and
// never part of the sentence said back.
import { setupI18n } from "@lingui/core";
import { compileMessage } from "@lingui/message-utils/compileMessage";
import sharp from "sharp";
import { and, desc, eq, like, or } from "drizzle-orm";
import { db } from "@/db";
import { attachments, conversations } from "@/db/schema";
import { readAttachment } from "@/lib/attachments";
import type { ThingRecord } from "@maipai/spec/gen/ts/thing-record.js";
import type { PersonRow } from "@/types";
import { askPictureBytes } from "@/lib/chatPictures";
import { describeMark, matchMark, type AskPicture } from "@/lib/perception/logoMark";
import { rememberedMarks } from "@/lib/perception/thingMemory";
import { PLACE_MODEL_ID, PLACE_MODEL_SHA256 } from "@/lib/placeSurvey";
import { answerUpload } from "@/lib/perception/chatUpload";
import { identifyLogo, teachLogo } from "@/lib/perception/logoMemory";
import { forgetKnown, knowOnce } from "@/lib/perception/knowOnce";
import { lookAtScreen } from "@/lib/perception/privateScreen";
import { answerImageSearch } from "@/lib/packageHost";
import { fetchAnswerImages } from "@/lib/answerImages/fetch";
import type { ScreenVerdict } from "@/lib/perception/privateScreen";
import { rememberThing, type ThingFingerprint } from "@/lib/perception/thingMemory";
import { getStackClient } from "@/lib/stackEngine";
import { resolveLocale } from "@/lib/locale";
import { notificationLanguage } from "@/lib/i18nServer";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { requireAdultActor } from "@/lib/perception/cameraSource";
import { loadPictureParts, VISION_PICTURE_TOKENS } from "@/lib/chatPictures";
import { latestPictureId } from "@/lib/pictures/editTool";

/** Longest side of the JPEG the Stack is asked about; a bigger picture is scaled down, never scaled up. */
const MAX_SIDE = 1280;
/** Twenty seconds, the same bound every other image-tool call runs under. */
const STACK_TIMEOUT_MS = 20_000;
/** Where a taught thing says it came from. */
const SOURCE = "chat upload";

/** The English template of every line this module says. An i18n magic comment marks each literal so `lingui extract` sees them. */
const COPY = {
  taught: /*i18n*/ { id: "identify.thing.taught", message: "Got it: I am keeping this as {name}, and I will recognise it next time you show me." },
  refused: /*i18n*/ { id: "identify.thing.refused", message: "I could not keep this one. Turn on Remember things at home in Settings, then teach it again." },
  unknown: /*i18n*/ { id: "identify.thing.unknown", message: "I do not recognise it. Send the picture again with the name you want, and I will keep it for next time." },
  named: /*i18n*/ { id: "identify.thing.named", message: "That looks like {name}." },
  stack_down: /*i18n*/ { id: "identify.thing.stack_down", message: "The Stack did not answer, so I could not look at this picture. Start the Stack, then send the picture again." },
  unreadable: /*i18n*/ { id: "identify.thing.unreadable", message: "I could not open that picture. Send it again as a photo." },
  bad_reply: /*i18n*/ { id: "identify.thing.bad_reply", message: "The Stack answered without a usable fingerprint, so I cannot compare this picture yet. Check the image tools in Settings, then send it again." },
} as const;

type CopyKey = keyof typeof COPY;

/** Hand-written Spanish for the same lines, keyed like COPY. */
const ES: Record<CopyKey, string> = {
  taught: "Entendido: lo guardo como {name}, y la próxima vez lo voy a reconocer.",
  refused: "No pude guardarlo. Activa Recordar las cosas de la casa en Ajustes y enséñamelo otra vez.",
  unknown: "No lo reconozco. Manda la foto otra vez con el nombre que quieras y lo guardaré para la próxima.",
  named: "Eso parece {name}.",
  stack_down: "El Stack no respondió, así que no pude ver esta foto. Enciende el Stack y manda la foto otra vez.",
  unreadable: "No pude abrir esa foto. Mándala otra vez como fotografía.",
  bad_reply: "El Stack respondió sin una huella utilizable, así que todavía no puedo comparar esta foto. Revisa las herramientas de imagen en Ajustes y mándala otra vez.",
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

/** The language a line is said in: Spanish for a Spanish-speaking adult, English for everyone else. */
function langFor(actor: PersonRow | null | undefined): "en" | "es" {
  return actor && speakerAgeBand(actor, new Date()) === "adult" ? notificationLanguage(resolveLocale(actor)) : "en";
}

export interface IdentifyThingDeps {
  /** The Stack's fingerprint of one JPEG, decoded the way lib/placeSurvey.ts decodes it. */
  fingerprint(jpeg: Uint8Array): Promise<ThingFingerprint>;
  /** The words the Stack reads off one JPEG. */
  readText(jpeg: Uint8Array): Promise<{ lines: { text: string }[]; language: string }>;
  /** The screen's kind in one word: media, private or unsure. Anything else counts as private. */
  classify(picture: Uint8Array): Promise<string | null>;
  /** One question to the local vision model about one picture; lets a taught mark be known on another item. */
  askPicture?: AskPicture;
  /** Pictures found by words, each with the name searched and its fingerprint. Absent means no logo is searched for. */
  logoCandidates?(actor: PersonRow, query: string): Promise<{ brand: string; fingerprint: ThingFingerprint }[]>;
}

/** One JPEG out of any picture format, longest side at most MAX_SIDE. Throws when the bytes are not a picture at all. */
async function toJpeg(picture: Uint8Array): Promise<Uint8Array> {
  const buffer = await sharp(picture)
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  return new Uint8Array(buffer);
}

function stackForm(jpeg: Uint8Array, extra?: { source?: string }): FormData {
  const form = new FormData();
  form.set("image", new Blob([jpeg], { type: "image/jpeg" }), "picture.jpg");
  if (extra?.source) form.set("source", extra.source);
  return form;
}

/** The Stack's fingerprint reply as a ThingFingerprint, or null when the reply carries no usable vector. */
function decodeFingerprint(raw: unknown): ThingFingerprint | null {
  const body = raw as { vector_b64?: unknown; dims?: unknown; model?: unknown };
  if (typeof body.vector_b64 !== "string" || body.model !== PLACE_MODEL_ID) return null;
  const bytes = Buffer.from(body.vector_b64, "base64");
  const floats = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  if (floats.length === 0 || floats.length !== body.dims) return null;
  return { model_id: PLACE_MODEL_ID, model_sha256: PLACE_MODEL_SHA256, dim: floats.length, embedding: Array.from(floats) };
}

export function identifyThingDefaultDeps(): IdentifyThingDeps {
  return {
    fingerprint: async (jpeg) => {
      const decoded = decodeFingerprint(await getStackClient().thingFingerprint(stackForm(jpeg, { source: SOURCE }), { signal: AbortSignal.timeout(STACK_TIMEOUT_MS) }));
      if (!decoded) throw new Error("the Stack answered without a usable fingerprint");
      return decoded;
    },
    readText: async (jpeg) => {
      const body = (await getStackClient().readPictureText(stackForm(jpeg), { signal: AbortSignal.timeout(STACK_TIMEOUT_MS) })) as { lines?: unknown; language?: unknown };
      const lines = (Array.isArray(body.lines) ? body.lines : [])
        .map((entry) => entry as { text?: unknown })
        .filter((entry): entry is { text: string } => typeof entry.text === "string")
        .map((entry) => ({ text: entry.text }));
      return { lines, language: typeof body.language === "string" ? body.language : "und" };
    },
    logoCandidates: async (actor, query) => {
      const rows = (await answerImageSearch(`${query} logo`, actor, "adult")).slice(0, 6);
      if (rows.length === 0) return [];
      const fetched = await fetchAnswerImages(rows.map((row, i) => ({ id: `c${i}`, url: row.image })));
      const found: { brand: string; fingerprint: ThingFingerprint }[] = [];
      for (const image of fetched.images) {
        const decoded = decodeFingerprint(await getStackClient().thingFingerprint(stackForm(await toJpeg(image.full), { source: SOURCE }), { signal: AbortSignal.timeout(STACK_TIMEOUT_MS) }));
        if (decoded) found.push({ brand: query, fingerprint: decoded });
      }
      return found;
    },
    classify: async (picture) => askPictureBytes(picture, "image/jpeg", CLASSIFY_SYSTEM, CLASSIFY_QUESTION),
    askPicture: async (jpeg, system, question) => askPictureBytes(jpeg, "image/jpeg", system, question),
  };
}

const CLASSIFY_SYSTEM = "You sort one picture for a home companion. Answer with exactly one word: media only when the picture is a frame from a film, television show or published video, or shows a screen playing one; private when it shows messages, mail, accounts, documents or passwords, or a person or room that is not part of such a work, such as a family photo or a snapshot taken at home; unsure when you cannot tell.";
const CLASSIFY_QUESTION = "What kind of picture is this? Answer with one word.";

/** The name of a remembered thing: the brand in front when there is one, the kind alone when there is not. */
function nameOf(thing: { kind: string; brand: string | null }): string {
  return thing.brand && thing.brand.length > 0 ? `${thing.brand} ${thing.kind}` : thing.kind;
}

/** One word from the classifier into the closed set: anything but exactly media or unsure counts as private. */
export function sortVerdict(said: string | null): ScreenVerdict {
  const word = said?.trim().toLowerCase();
  return word === "media" || word === "unsure" ? word : "private";
}

/** Identifies one uploaded picture. With `rememberAs` the thing is kept under that kind and answered by name next time; without it the loop runs
 * and nothing is written. Read screen text stays out of the sentence said back. */
export async function runIdentifyThing(
  input: { actor: PersonRow; companion: string | null; picture: Uint8Array; rememberAs?: string; logo?: boolean },
  deps: IdentifyThingDeps = identifyThingDefaultDeps(),
): Promise<string> {
  const lang = langFor(input.actor);
  let jpeg: Uint8Array;
  try {
    jpeg = await toJpeg(input.picture);
  } catch {
    return line("unreadable", {}, lang);
  }

  const wanted = input.rememberAs?.trim();
  const known = `identify:${input.actor.id}:${input.companion ?? ""}:`;
  if (wanted) forgetKnown(known);
  if (wanted && input.logo) {
    let saved: ThingRecord | null = null;
    try {
      const shape = deps.askPicture ? await describeMark(jpeg, deps.askPicture) : null;
      saved = await teachLogo({ companion: input.companion, name: wanted, picture: jpeg.slice(), source: SOURCE, at: new Date().toISOString(), shape }, deps.fingerprint);
    } catch (error) {
      return failureLine(error, lang);
    }
    return saved ? line("taught", { name: wanted }, lang) : line("refused", {}, lang);
  }
  if (wanted) {
    let fingerprint: ThingFingerprint;
    try {
      fingerprint = await deps.fingerprint(jpeg);
    } catch (error) {
      return failureLine(error, lang);
    }
    let saved: ThingRecord | null = null;
    try {
      saved = rememberThing({ companion: input.companion, kind: wanted, brand: null, source: SOURCE, at: new Date().toISOString(), fingerprint });
    } catch {
      saved = null;
    }
    return saved ? line("taught", { name: nameOf(saved) }, lang) : line("refused", {}, lang);
  }

  // A logo ask searches the words on the picture, so it is always looked at afresh.
  if (input.logo) {
    try { return await lookAtPicture(input, jpeg, lang, deps); }
    catch (error) { if (error instanceof Unsettled) return error.message; throw error; }
  }

  // PERCEPT-18: the very same picture asked about again is answered from the last look, without another pass over it. Only a name is kept:
  // a failure or a "not known" is thrown past the store so the next ask tries again.
  try {
    const looked = await knowOnce<string>(`${known}${lang}`, jpeg, {
      fingerprint: async () => { throw new Error("recall runs inside the look itself"); },
      recall: async () => null,
      costly: () => lookAtPicture(input, jpeg, lang, deps),
    });
    return looked.answer;
  } catch (error) {
    if (error instanceof Unsettled) return error.message;
    throw error;
  }
}

/** A line that says the look did not finish, so it is said once and never remembered. */
class Unsettled extends Error {}

async function lookAtPicture(input: { actor: PersonRow; companion: string | null; logo?: boolean }, jpeg: Uint8Array, lang: "en" | "es", deps: IdentifyThingDeps): Promise<string> {
  let looked;
  try {
    looked = await answerUpload(jpeg, {
      companion: input.companion,
      now: Date.now,
      fingerprint: deps.fingerprint,
      screen: { classify: async (picture) => sortVerdict(await deps.classify(picture)), readText: deps.readText },
      search: async () => null,
      maySearch: () => false,
      mayName: () => true,
    });
  } catch (error) {
    throw new Unsettled(failureLine(error, lang));
  }

  // answerUpload checks memory first, so a remembered thing is named straight away and the loop never runs for it.
  if (looked.answer) return line("named", { name: looked.answer }, lang);
  // A fingerprint that failed means the Stack never answered, which is worth saying rather than passing off as an unknown thing.
  if (looked.failed.includes("fingerprint")) throw new Unsettled(line("stack_down", {}, lang));
  // PERCEPT-27: a taught mark on another item matches no picture vector, so it is checked by its described shape.
  const marked = deps.askPicture ? await matchMark(jpeg, rememberedMarks(input.companion), deps.askPicture) : null;
  if (marked) return line("named", { name: marked }, lang);
  if (input.logo) {
    // Words are searched only when the picture is positively published media (rule I5).
    try {
      const screen = await lookAtScreen(jpeg, { classify: async (picture) => sortVerdict(await deps.classify(picture)), readText: deps.readText });
      const logo = await identifyLogo(
        { companion: input.companion, fingerprint: await deps.fingerprint(jpeg), words: screen.lines, screen: screen.screen, source: SOURCE, at: new Date().toISOString() },
        { search: async (query) => (deps.logoCandidates ? deps.logoCandidates(input.actor, query) : []) },
      );
      if (logo?.brand) return line("named", { name: logo.brand }, lang);
    } catch (error) {
      throw new Unsettled(failureLine(error, lang));
    }
  }
  throw new Unsettled(line("unknown", {}, lang));   // not knowing is never kept: the next look may know
}

/** What went wrong and what to do next, from whatever the Stack call threw. */
function failureLine(error: unknown, lang: "en" | "es"): string {
  const message = error instanceof Error ? error.message : String(error);
  return /fingerprint/i.test(message) ? line("bad_reply", {}, lang) : line("stack_down", {}, lang);
}

/** The `identify_thing` offer gate: an adult on an adult turn with a picture in the chat. */
export function identifyThingAllowed(actor: PersonRow, band: AgeBand, hasPicture: boolean): boolean {
  return isAdultBand(band) && requireAdultActor(actor).ok && hasPicture;
}

/** Whether this person has a video in the chat, so the tool that looks at it is offered. */
export function hasVideoInChat(actor: PersonRow, conversationId: string): boolean {
  return Boolean(db.select({ id: attachments.id }).from(attachments)
    .where(and(eq(attachments.conversationId, conversationId), eq(attachments.ownerPersonId, actor.id), like(attachments.mediaType, "video/%"))).get());
}

/** The bytes of this person's newest attachment in the chat when it is a video, else null. */
function newestVideo(actor: PersonRow, conversationId: string): Uint8Array | null {
  const row = db.select({ id: attachments.id, mediaType: attachments.mediaType }).from(attachments)
    .where(and(eq(attachments.conversationId, conversationId), eq(attachments.ownerPersonId, actor.id), or(like(attachments.mediaType, "video/%"), like(attachments.mediaType, "image/%"))))
    .orderBy(desc(attachments.createdAt), desc(attachments.hlc)).get();
  if (!row || !row.mediaType.startsWith("video/")) return null;
  const read = readAttachment(actor, row.id);
  return read.ok ? read.value.bytes : null;
}

/** One `identify_thing` tool call, on the newest picture of this chat. */
export async function identifyThingInChat(
  input: { actor: PersonRow; rememberAs: string; logo?: boolean; conversationId: string; temporary: boolean },
  deps?: IdentifyThingDeps,
): Promise<string> {
  // PERCEPT-62: what is taught or recalled here belongs to this chat's companion and to no other.
  const companion = db.select({ companionId: conversations.companionId }).from(conversations).where(eq(conversations.id, input.conversationId)).get()?.companionId ?? null;
  // PERCEPT-26: a video newer than any picture is what is being asked about. A temporary chat stores no video, so it has none.
  const video = input.temporary ? null : newestVideo(input.actor, input.conversationId);
  if (video) {
    const { runIdentifyVideo } = await import("@/lib/identifyVideo");
    return runIdentifyVideo({ actor: input.actor, companion, video });
  }
  const id = latestPictureId(input.actor, input.conversationId, input.temporary);
  if (!id) return "Send a picture of the thing, then ask again.";
  const loaded = loadPictureParts(input.actor, input.conversationId, input.temporary, [{ id, name: "picture", media_type: "image/jpeg", width: 1, height: 1 }], VISION_PICTURE_TOKENS);
  const url = loaded.parts[0]?.url;
  if (!url) return "I could not open that picture. Send it again.";
  // A temporary chat leaves no trace, so nothing is taught from one.
  const rememberAs = input.temporary ? "" : input.rememberAs;
  return runIdentifyThing({ actor: input.actor, companion, picture: new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64")), rememberAs, logo: input.logo }, deps);
}
