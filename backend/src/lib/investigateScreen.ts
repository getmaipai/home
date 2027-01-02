// PERCEPT-24/25: work out what is on a screen for someone who asked. The still is read on this machine only: its words,
// what it shows, and pictures found by searching those words, compared here. What the screen says is listened to while the
// task runs, and names, titles and clues from it join the search. Only words leave the home (rule I5), built by
// buildOutboundQuery. A private or unsure screen records nothing and searches nothing. Picture and transcript live in
// memory for this call and are never stored or logged.
import { aimedPicture } from "@/lib/findAim";
import { lookedAt } from "@/lib/placeSighting";
import { geometryOf } from "@/lib/robotGeometry";
import { sourceLabelerFor } from "@/lib/robotSourceLabel";
import { noteDeviceTurnStage } from "@/lib/robotTurnTrace";
import { dropMediaTitle, holdMediaTitle, mediaHeardRecently, noteScreenTurn } from "@/lib/perception/mediaDialogue";
import sharp from "sharp";
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { db } from "@/db";
import { people } from "@/db/schema";
import { askPictureBytes, describePictureBytes, loadPictureParts, VISION_PICTURE_TOKENS } from "@/lib/chatPictures";
import { completeViaStackRequest } from "@/lib/llm";
import { transcribeAudioClip } from "@/lib/stt";
import { encodeWav } from "@/lib/sttSession";
import { getStackClient } from "@/lib/stackEngine";
import { answerImageSearch, householdSearch } from "@/lib/packageHost";
import { mayUse } from "@/lib/filter/pass";
import { fetchAnswerImages } from "@/lib/answerImages/fetch";
import { requestDialogueClip, type DialogueClip } from "@/lib/music/dialogueClips";
import { latestPictureId } from "@/lib/pictures/editTool";
import { lookAtScreen, screenEvidence, type ScreenVerdict } from "@/lib/perception/privateScreen";
import { buildOutboundQuery, type Evidence } from "@/lib/perception/outboundWords";
import { whatIsPlaying } from "@/lib/perception/whatIsPlaying";
import { identifySong } from "@/lib/music/identify";
import { listCameras, pictureFrom } from "@/lib/perception/cameraSource";
import { isAdultBand } from "@/lib/audience";
import { getDeviceById } from "@/lib/devices";
import { pictureOnce, robotVisionMode } from "@/lib/robotVision";

const MAX_CLIPS = 6;
const LISTEN_MS = 60_000;
const MAX_SEARCHES = 3;
const COMPARE_IMAGES = 6;
/** Cosine at which a found picture counts as the same frame. Not measured. */
const SAME_PICTURE = 0.8;

export type SearchRow = { title: string; url: string; text: string };
export type Cues = { names: string[]; titles: string[]; clues: string[] };
export interface InvestigateDeps {
  now(): number;
  classify(jpeg: Uint8Array): Promise<ScreenVerdict>;
  readText(jpeg: Uint8Array): Promise<{ lines: { text: string }[]; language: string }>;
  describe(jpeg: Uint8Array): Promise<string | null>;
  playingTitle(deviceId: string): Promise<string | null>;
  clip(deviceId: string): Promise<DialogueClip | null>;
  identify?(clip: DialogueClip): Promise<string | null>;
  transcribe(clip: DialogueClip): Promise<string>;
  cues(heard: string): Promise<Cues>;
  /** Titles of pictures found by these words that match the still, compared on this machine. */
  matchingPictures(query: string, still: Uint8Array): Promise<string[]>;
  search(query: string): Promise<SearchRow[]>;
  synopsis(evidence: string[], rows: SearchRow[]): Promise<string | null>;
  householdNames(): string[];
}
/** How sure the lookup is of what is playing, and what says so. `named` needs evidence that agrees; `guess` is one supported search result;
 * `none` is anything less. Basis tokens only, never the words. */
export type TitleBasis = "player" | "song" | "picture_match" | "screen_title" | "heard_title" | "heard_name" | "screen_words";
export type TitleEvidence = { level: "named" | "guess" | "none"; name: string | null; basis: TitleBasis[] };
export type Investigation = { screen: ScreenVerdict; synopsis: string | null; queries: string[]; results: SearchRow[]; title: TitleEvidence; scene: string | null; /** Words read on the screen, said back as words on the screen and never as a title. */ read: string[] };

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** True when a clue of some substance (two words, or six letters) is found inside the other text. */
function within(clue: string, text: string): boolean {
  const needle = plain(clue);
  if (needle.length < 6 && needle.split(" ").length < 2) return false;
  return needle.length >= 4 && ` ${plain(text)} `.includes(` ${needle} `);
}

/** Naming a title takes evidence that agrees (design note, "Naming a title"). What a player reports, an identified song, or a found picture that
 * matches the still names it alone. Words read on the screen or a title heard in the dialogue name it only when a search result's title carries
 * them too. A heard name or screen words found in one search result make a guess. Everything else names nothing. */
export function titleEvidence(input: { playerTitle?: string | null; songTitle?: string | null; pictureTitles?: string[]; screenLines?: string[]; heardTitles?: string[]; heardNames?: string[]; results?: SearchRow[] }): TitleEvidence {
  if (input.playerTitle) return { level: "named", name: input.playerTitle, basis: ["player"] };
  if (input.songTitle) return { level: "named", name: input.songTitle, basis: ["song"] };
  if (input.pictureTitles?.[0]) return { level: "named", name: input.pictureTitles[0], basis: ["picture_match"] };
  const rows = input.results ?? [];
  for (const row of rows) {
    const basis: TitleBasis[] = [];
    if (input.heardTitles?.some((title) => within(title, row.title))) basis.push("heard_title");
    if (input.screenLines?.some((line) => within(line, row.title))) basis.push("screen_title");
    if (basis.length > 0) return { level: "named", name: row.title, basis };
  }
  for (const row of rows) {
    const basis: TitleBasis[] = [];
    if (input.heardNames?.some((name) => within(name, `${row.title} ${row.text}`))) basis.push("heard_name");
    if (input.screenLines?.some((line) => within(line, row.text))) basis.push("screen_words");
    if (basis.length > 0) return { level: "guess", name: row.title, basis };
  }
  return { level: "none", name: null, basis: [] };
}

/** Room talk can reach the microphone while a screen plays: nothing naming someone of this home is searched. */
export function withoutHousehold(words: string[], household: string[]): string[] {
  const parts = household.flatMap((name) => name.toLowerCase().split(/\s+/)).filter((part) => part.length > 1);
  if (parts.length === 0) return words;
  const named = new RegExp(`(^|[^\\p{L}])(${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})($|[^\\p{L}])`, "iu");
  return words.filter((word) => !named.test(word));
}

export async function investigate(input: { title: string; picture: Uint8Array; deviceId: string | null; sourceId?: string }, deps: InvestigateDeps): Promise<Investigation> {
  const look = await lookAtScreen(input.picture, { classify: deps.classify, readText: deps.readText });
  if (look.screen !== "media") {
    if (input.deviceId) dropMediaTitle(input.deviceId);
    return { screen: look.screen, synopsis: null, queries: [], results: [], title: { level: "none", name: null, basis: [] }, scene: null, read: [] };
  }

  const household = deps.householdNames();
  const media = (kind: Evidence["kind"], texts: string[]): Evidence[] => withoutHousehold(texts, household).map((text) => ({ kind, text, screen: "media" as const }));
  const title = input.title || (input.deviceId ? (await deps.playingTitle(input.deviceId)) ?? "" : "");
  if (input.deviceId && title) holdMediaTitle(input.deviceId, title, "title", deps.now(), input.sourceId ?? input.deviceId);
  let firstClip: DialogueClip | null = null;
  let songTitle: string | null = null;
  if (!title && input.deviceId) {
    firstClip = await deps.clip(input.deviceId).catch(() => null);
    if (firstClip && deps.identify) songTitle = await deps.identify(firstClip).catch(() => null);
    if (songTitle) holdMediaTitle(input.deviceId, songTitle, "title", deps.now(), input.sourceId ?? input.deviceId);
  }
  const scene = await deps.describe(input.picture).catch(() => null);
  const evidence: Evidence[] = [...(title ? media("title", [title]) : []), ...(songTitle ? media("title", [songTitle]) : []), ...screenEvidence(look).filter((entry) => withoutHousehold([entry.text], household).length > 0)];

  const queries: string[] = [];
  let results: SearchRow[] = [];
  const searchNow = async (): Promise<void> => {
    // Home and Home Assistant now-playing metadata is already a local answer; web search is only a fallback.
    if (title || songTitle || queries.length >= MAX_SEARCHES) return;
    const query = buildOutboundQuery(evidence);
    if (!query || queries.includes(query)) return;
    queries.push(query);
    results = [...results, ...(await deps.search(query).catch(() => []))].filter((row, i, all) => all.findIndex((other) => other.url === row.url) === i);
  };
  await searchNow();

  const pictureTitles = queries[0] ? await deps.matchingPictures(queries[0], input.picture).catch(() => []) : [];
  evidence.push(...media("screen_text", pictureTitles));
  const heardTitles: string[] = [];
  const heardNames: string[] = [];

  if (input.deviceId) {
    const started = deps.now();
    const seen = new Set<string>();
    let quiet = 0;
    for (let i = 0; i < MAX_CLIPS && quiet < 2 && deps.now() - started < LISTEN_MS; i += 1) {
      const clip = i === 0 && firstClip ? firstClip : await deps.clip(input.deviceId).catch(() => null);
      if (!clip) break;
      const heard = await deps.transcribe(clip).catch(() => "");
      const cues = heard ? await deps.cues(heard).catch(() => null) : null;
      if (cues) { heardTitles.push(...withoutHousehold(cues.titles, household)); heardNames.push(...withoutHousehold(cues.names, household)); }
      const fresh = cues
        ? [...media("media_name", cues.names), ...media("screen_text", [...cues.titles, ...cues.clues])].filter((entry) => !seen.has(entry.text.toLowerCase()))
        : [];
      for (const entry of fresh) seen.add(entry.text.toLowerCase());
      evidence.push(...fresh);
      quiet = fresh.length > 0 ? 0 : quiet + 1;
      // The first cues are searched at once; later ones are gathered into the next search.
      if (fresh.length > 0 && queries.length < MAX_SEARCHES - 1) await searchNow();
    }
  }
  await searchNow();

  const named = titleEvidence({ playerTitle: title || null, songTitle, pictureTitles: withoutHousehold(pictureTitles, household), screenLines: withoutHousehold(look.lines, household), heardTitles, heardNames, results: results.slice(0, 6) });
  // The synopsis model is told what it may name: a title only when the evidence agrees on one.
  const may = named.level === "named" ? `Confirmed title: ${named.name}. Name no other title.` : "No title is confirmed. Do not name a title; say what kind of video it is and what you are unsure of.";
  const words = [may, ...evidence.map((entry) => entry.text), ...(scene ? [`The picture shows: ${scene}`] : [])];
  const synopsis = await deps.synopsis(words, results.slice(0, 6)).catch(() => null);
  return { screen: "media", synopsis, queries, results: results.slice(0, 6), title: named, scene, read: withoutHousehold(look.lines, household).filter((line) => line.length <= 60).slice(0, 3) };
}

const stackForm = (jpeg: Uint8Array, source?: string): FormData => {
  const form = new FormData();
  form.set("image", new Blob([jpeg], { type: "image/jpeg" }), "still.jpg");
  if (source) form.set("source", source);
  return form;
};

async function fingerprint(jpeg: Uint8Array): Promise<Float32Array | null> {
  const raw = (await getStackClient().thingFingerprint(stackForm(jpeg, "investigate"), { signal: AbortSignal.timeout(20_000) })) as { vector_b64?: unknown };
  if (typeof raw.vector_b64 !== "string") return null;
  const bytes = Buffer.from(raw.vector_b64, "base64");
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

const cosine = (a: Float32Array, b: Float32Array): number => {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i]! * (b[i] ?? 0); na += a[i]! ** 2; nb += (b[i] ?? 0) ** 2; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

async function ask(system: string, user: string, schema: object, name: string): Promise<Record<string, unknown> | null> {
  const result = await completeViaStackRequest("chat", {
    model: "chat", stream: false, temperature: 0, max_tokens: 300, // answer-budget
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }, chat_template_kwargs: { enable_thinking: false },
  }, AbortSignal.timeout(30_000), { timeoutMs: 30_000 });
  if (!result.ok) return null;
  const content = (result.data as { choices?: Array<{ message?: { content?: string | null } }> }).choices?.[0]?.message?.content;
  return typeof content === "string" ? (JSON.parse(content) as Record<string, unknown>) : null;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, 6) : []);
const LIST = { type: "array", items: { type: "string" }, maxItems: 6 } as const;

export function defaultDeps(actor: PersonRow, band: AgeBand): InvestigateDeps {
  return {
    now: Date.now,
    classify: async (jpeg) => {
      const said = (await askPictureBytes(jpeg, "image/jpeg", "You sort one picture. Answer with exactly one word: media only when the picture is a frame from a film, television show or published video, or shows a screen playing one; private when it shows messages, mail, accounts, documents or passwords, or a person or room that is not part of such a work; unsure when you cannot tell.", "What kind of picture is this? Answer with one word."))?.trim().toLowerCase().replace(/\.$/, "");
      return said === "media" || said === "unsure" ? said : "private";
    },
    readText: async (jpeg) => {
      const body = (await getStackClient().readPictureText(stackForm(jpeg), { signal: AbortSignal.timeout(20_000) })) as { lines?: unknown; language?: unknown };
      const lines = (Array.isArray(body.lines) ? body.lines : []).filter((l): l is { text: string } => typeof (l as { text?: unknown }).text === "string");
      return { lines, language: typeof body.language === "string" ? body.language : "und" };
    },
    describe: (jpeg) => describePictureBytes(jpeg, "image/jpeg"),
    playingTitle: async (deviceId) => {
      const playing = await whatIsPlaying(deviceId);
      return playing ? [playing.series, playing.title].filter(Boolean).join(" ") : null;
    },
    identify: async (clip) => {
      // Song identification reads a container file; a raw clip from a robot is wrapped as WAV first, as transcribe does below.
      let bytes = clip.bytes;
      if (clip.pcmRate !== null) {
        const view = new DataView(clip.bytes.buffer, clip.bytes.byteOffset, clip.bytes.byteLength);
        bytes = encodeWav(Float32Array.from({ length: Math.floor(clip.bytes.byteLength / 2) }, (_, i) => view.getInt16(i * 2, true) / 32768), clip.pcmRate);
      }
      const outcome = await identifySong({ bytes, kind: { kind: "container" } });
      return outcome.status === "matched" ? `${outcome.result.title}${outcome.result.artist ? ` by ${outcome.result.artist}` : ""}` : null;
    },
    // PERCEPT-23 (rules I1, I3): room speech is asked for only while a television or music is on.
    clip: async (deviceId) => (mediaHeardRecently(deviceId) ? requestDialogueClip(deviceId) : null),
    transcribe: async (clip) => {
      if (clip.pcmRate === null) return transcribeAudioClip(clip.bytes, "audio/wav");
      const view = new DataView(clip.bytes.buffer, clip.bytes.byteOffset, clip.bytes.byteLength);
      const samples = Float32Array.from({ length: Math.floor(clip.bytes.byteLength / 2) }, (_, i) => view.getInt16(i * 2, true) / 32768);
      return transcribeAudioClip(encodeWav(samples, clip.pcmRate), "audio/wav");
    },
    cues: async (heard) => {
      const got = await ask("From these words spoken in a video, list the people's names said, the titles of works said, and other short clues about what the video is (subject, format, brand). Copy them as said. Leave a list empty when there is nothing.", heard, { type: "object", properties: { names: LIST, titles: LIST, clues: LIST }, required: ["names", "titles", "clues"], additionalProperties: false }, "cues");
      return { names: strings(got?.names), titles: strings(got?.titles), clues: strings(got?.clues) };
    },
    matchingPictures: async (query, still) => {
      const rows = (await answerImageSearch(query, actor, band)).slice(0, COMPARE_IMAGES);
      if (rows.length === 0) return [];
      const wanted = await fingerprint(still);
      if (!wanted) return [];
      const fetched = await fetchAnswerImages(rows.map((row, i) => ({ id: `c${i}`, url: row.image })));
      const titles: string[] = [];
      for (const image of fetched.images) {
        const jpeg = new Uint8Array(await sharp(image.full).jpeg().toBuffer());
        const vector = await fingerprint(jpeg).catch(() => null);
        const row = rows[Number(image.id.slice(1))];
        if (row && vector && cosine(wanted, vector) >= SAME_PICTURE) titles.push(row.title);
      }
      return titles.slice(0, 2);
    },
    search: async (query) => {
      // A person who may not use web search gets none here either. Web only: the query is heard or seen text, not a title.
      if (!mayUse(actor, "websearch")) return [];
      const result = await householdSearch({ actor, args: { query }, webOnly: true, runtime: { band } }) as { rows?: unknown };
      const rows = result.rows;
      return (Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [])
        .map((row) => ({ title: String(row.title ?? ""), url: String(row.url ?? ""), text: String(row.snippet ?? row.content ?? row.text ?? "").slice(0, 400) }))
        .filter((row) => row.url.startsWith("http"));
    },
    synopsis: async (evidence, rows) => {
      const got = await ask("Say in at most 40 words what this video or show is, from the evidence and search results. Say what you are unsure of. Do not invent names.", `Evidence:\n${evidence.join("\n")}\n\nSearch results:\n${rows.map((r) => `${r.title}: ${r.text}`).join("\n")}`, { type: "object", properties: { synopsis: { type: "string" } }, required: ["synopsis"], additionalProperties: false }, "synopsis");
      return typeof got?.synopsis === "string" ? got.synopsis : null;
    },
    householdNames: () => db.select({ name: people.displayName }).from(people).all().map((row) => row.name),
  };
}

/** One `investigate_screen` tool call: the newest picture of the chat, else the named or only camera. */
export async function investigateInChat(
  input: { actor: PersonRow; band: AgeBand; title: string; camera: string; deviceId: string | null; conversationId: string; temporary: boolean; robotWaitMs?: number; turnId?: string },
  deps?: InvestigateDeps,
  lookAtSource?: (deviceId: string) => Promise<Uint8Array | null>,
): Promise<string> {
  if (!isAdultBand(input.band)) return "Only an adult can ask me to look into what is on a screen.";
  if (input.turnId) noteScreenTurn(input.turnId, "used");
  let picture: Uint8Array | null = null;
  const id = latestPictureId(input.actor, input.conversationId, input.temporary);
  if (id && !input.camera) {
    const loaded = loadPictureParts(input.actor, input.conversationId, input.temporary, [{ id, name: "picture", media_type: "image/jpeg", width: 1, height: 1 }], VISION_PICTURE_TOKENS);
    const url = loaded.parts[0]?.url;
    if (url) picture = new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  } else if (!input.camera && input.deviceId && getDeviceById(input.deviceId)?.kind === "robot") {
    // PERCEPT-59: spoken to a robot with no camera named, the robot's own camera is the source.
    // The robot faces whoever asked. Where the screen is comes from the source label: the screen that last spoke, the room map's
    // television, or the other voice in the room. Only when nothing says where one is (or no picture came back) is what the robot
    // sees now used.
    const aimed = () => { if (input.turnId) noteScreenTurn(input.turnId, "aimed"); };
    picture = await (lookAtSource ? lookAtSource(input.deviceId) : pictureOfScreen(input.deviceId, aimed)).catch(() => null) ?? await pictureOnce(input.deviceId, input.robotWaitMs);
    if (!picture) return "Send a picture of the screen, or tell me which camera can see it, then ask again.";
  } else {
    const camera = input.camera || (listCameras().length === 1 ? listCameras()[0]! : "");
    if (camera) {
      const shot = await pictureFrom(input.actor, camera);
      if (!shot.ok) return shot.error;
      picture = shot.value.bytes;
    }
  }
  if (!picture) return "Send a picture of the screen, or tell me which camera can see it, then ask again.";
  const jpeg = new Uint8Array(await sharp(picture).resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer());
  const sourceId = input.camera || (input.deviceId ? `robot:${input.deviceId}` : input.conversationId);
  const found = await investigate({ title: input.title, picture: jpeg, deviceId: input.deviceId, sourceId }, deps ?? defaultDeps(input.actor, input.band));
  noteDeviceTurnStage(input.deviceId, "robot_action", { reason: `screen:${found.screen}` });
  if (found.screen !== "media") return "I did not look into that: I could not tell it is a film, show or published video, so nothing was recorded or searched.";
  noteDeviceTurnStage(input.deviceId, "robot_action", { reason: `title:${found.title.level}` });
  for (const basis of found.title.basis) noteDeviceTurnStage(input.deviceId, "robot_action", { reason: `basis:${basis}` });
  return titleAnswer(found);
}

/** What is said for each evidence level: a title only when the evidence agrees on it, a hedge for one supported guess, and otherwise no title. */
export function titleAnswer(found: Investigation): string {
  if (found.title.level === "named") {
    const links = found.results.slice(0, 3).map((row) => `- ${row.title} (${row.url})`);
    return [found.synopsis ?? `This is ${found.title.name}.`, ...links].join("\n");
  }
  if (found.title.level === "guess") {
    const row = found.results.find((one) => one.title === found.title.name);
    return [`It might be ${found.title.name}, but I am not sure.`, ...(row ? [`- ${row.title} (${row.url})`] : [])].join("\n");
  }
  const read = found.read.length ? [`The screen reads: ${found.read.join(", ")}.`] : [];
  return ["I can't tell what is playing.", ...read, ...(found.synopsis ? [`What I can make out: ${found.synopsis}`] : found.scene ? [`What I can see: ${found.scene}`] : []), "Say the title or send a clearer picture and I will look again."].join(" ");
}

/** Yaws of a look-around for a screen, in degrees from the bot's front: each picture is about 70 degrees wide, so these five cover the
 * range a head turns. A body that cannot turn that far stops at its own limit and answers with what it sees there. */
const SWEEP_YAWS_DEG = [0, -60, 60, -110, 110];
/** A look this close to one already taken shows the same part of the room. */
const SAME_LOOK_DEG = 25;
/** The whole look-around ends after this long, found or not. */
const SWEEP_BUDGET_MS = 40_000;

const yawGap = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/** One picture of the screen a "what is playing" question means. The head turns to where the source label says a screen is (the one
 * that just spoke, the room map's, or the other voice in the room). When nothing says where, or that look shows no screen, the head
 * looks around its range until a picture shows one; the room map and the label learn where it is. Null when no picture came. */
export async function pictureOfScreen(deviceId: string, onAim: () => void = () => {}): Promise<Uint8Array | null> {
  const labeler = sourceLabelerFor(deviceId);
  const started = Date.now();
  const taken: number[] = [];
  let first: Uint8Array | null = null;
  // Home can say what a picture shows only for a bot whose camera it may use and knows the shape of.
  const readable = robotVisionMode(deviceId) !== "none" && geometryOf(deviceId) !== null;
  /** One aimed picture and whether it shows a screen (null when that could not be told). Null when no picture came. */
  const shows = async (yawDeg: number): Promise<{ jpeg: Uint8Array; screen: boolean | null } | null> => {
    const result = await aimedPicture(deviceId, yawDeg);
    if (!result) return null;
    onAim();
    taken.push(yawDeg);
    first ??= result.jpeg;
    const things = readable ? await lookedAt(deviceId, result.jpeg, result.pose).catch(() => null) : null;
    const screen = things?.filter((one) => one.screen === "tv" || one.screen === "monitor" || one.screen === "laptop").sort((a, b) => yawGap(a.bearing_deg, yawDeg) - yawGap(b.bearing_deg, yawDeg))[0];
    if (screen) labeler.sawScreen(screen.screen!, screen.bearing_deg);
    return { jpeg: result.jpeg, screen: things ? !!screen : null };
  };
  const look = labeler.screenToLookAt();
  noteDeviceTurnStage(deviceId, "robot_action", { reason: `aim:${look?.why ?? "none"}` });
  if (look) {
    const result = await shows(look.yawDeg);
    noteDeviceTurnStage(deviceId, "robot_action", { reason: result ? "aim:picture" : "aim:no_picture" });
    // No picture means the bot cannot aim right now, and a picture Home cannot check is taken as it is: no look-around either way.
    if (!result || result.screen !== false) return result?.jpeg ?? null;
  } else if (!readable) return null;
  noteDeviceTurnStage(deviceId, "robot_action", { reason: "aim:look_around" });
  for (const yawDeg of SWEEP_YAWS_DEG) {
    if (Date.now() - started > SWEEP_BUDGET_MS) break;
    if (taken.some((done) => yawGap(done, yawDeg) <= SAME_LOOK_DEG)) continue;
    const result = await shows(yawDeg);
    if (!result || result.screen === null) break;
    if (result.screen) {
      noteDeviceTurnStage(deviceId, "robot_action", { reason: "aim:found_screen" });
      return result.jpeg;
    }
  }
  noteDeviceTurnStage(deviceId, "robot_action", { reason: "aim:no_screen_found" });
  return first;
}
