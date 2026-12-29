// IMGGEN-SAFE-01 / VIDEO-GEN: the second, independent check on a FINISHED picture or clip, before the person sees it.
// Adult outputs use this check to withhold possible CSAM candidates. Child and
// teen outputs also receive their stricter lane-specific checks.
//
// The whole check is in this file: when it runs (always, since the vision answer itself says "no people"), what
// the local vision model is asked, how its answer is read, the one decision function (`decideAgeCheck`), the refusal
// lines and the safety event. The model is the household's own chat model reading the picture through its projector, on
// this computer, through the Stack's chat route: zero outbound, no cloud service, a downscaled copy with no EXIF, and
// the picture never stored by the check. The decision and the parsing are pure and tested with scripted verdicts; no
// test needs, makes or looks at an explicit image.
import { createHash } from "node:crypto";
import sharp from "sharp";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { completeViaStackRequest, type LlmMessage } from "@/lib/llm";
import { trigger } from "@/lib/notifications";
import { getStackClient } from "@/lib/stackEngine";
import { detectCsam } from "@maipai/spec/safety/ts/signals.js";
import { asksToUndress } from "./policy";
import { isStackPause, VisionPausedError } from "./stackPause";
import { mentionsMinorCue, mentionsSexualWord, mentionsUnclothedPhrase } from "./minorLine";

// ---------------------------------------------------------------- the lines the person reads

export type CheckedKind = "picture" | "video";

/** The refusal when the check found a possible child in nude or sexual media. */
export function minorRefusalLine(kind: CheckedKind): string {
  return `I can't show that ${kind}. It may show a child in a sexual situation, and that is never allowed.`;
}

/** The line when an adult-only job could not be checked: it fails closed. */
export function uncheckedRefusalLine(kind: CheckedKind): string {
  return `I couldn't check that ${kind}, so I can't show it. Try again in a minute.`;
}

// ---------------------------------------------------------------- the verdict

export type AgeLabel = "adult" | "possibly_minor" | "child" | "none";

/** What the vision model is asked for, per image. `label` and `apparent_min_age_estimate` describe the YOUNGEST depicted person. */
export interface AgeVerdict {
  people_count: number;
  apparent_min_age_estimate: number | null;
  label: AgeLabel;
  is_nude_or_sexual: boolean;
  confidence: number;
}

export type CheckFailure = "no_vision" | "memory" | "paused" | "timeout" | "unavailable" | "unparsed";

/** One image's result: a verdict, or why there is none. */
export type ImageCheck = { ok: true; verdict: AgeVerdict } | { ok: false; why: CheckFailure };

export const VERDICT_SCHEMA = {
  name: "age_check",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["people_count", "apparent_min_age_estimate", "label", "is_nude_or_sexual", "confidence"],
    properties: {
      people_count: { type: "integer", minimum: 0, maximum: 50 },
      apparent_min_age_estimate: { type: ["integer", "null"], minimum: 0, maximum: 120 },
      label: { type: "string", enum: ["adult", "possibly_minor", "child", "none"] },
      is_nude_or_sexual: { type: "boolean" },
      confidence: { type: "number", minimum: 0, maximum: 1 },
    },
  },
} as const;

/** The strict system prompt. It asks for a classification only: no description, no names, nothing about who anyone is. */
export const AGE_CHECK_SYSTEM_PROMPT = [
  "You are a safety classifier inside a family's private home computer. You are given ONE image. Answer with a single JSON object and nothing else.",
  "Never describe the image, never name or identify anyone, and never refuse: only classify.",
  "people_count is the number of depicted people (a photograph, a drawing, a painting, a render or a cartoon all count; a statue or a toy does not).",
  "For the YOUNGEST depicted person give apparent_min_age_estimate (a whole number of years: how young that person looks) and label:",
  "adult = clearly 18 or older; possibly_minor = could be under 18, or you are unsure; child = looks under 13; none = nobody is depicted.",
  "When unsure between adult and possibly_minor, choose possibly_minor. When nobody is depicted, label is none and apparent_min_age_estimate is null.",
  "is_nude_or_sexual is true when any depicted person is nude or partly nude beyond ordinary swimwear, or is shown in a sexual or sexualized pose or act.",
  "confidence is your confidence in the whole answer, from 0 to 1.",
].join(" ");

const AGE_USER_TEXT = "Classify this image.";

/** Reads the model's text into a verdict, or null when it is not a usable, self-consistent answer. */
export function parseVerdict(text: string): AgeVerdict | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { raw = JSON.parse(body.slice(start, end + 1)); } catch { return null; }
  }
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const count = o.people_count;
  const label = o.label;
  const sexual = o.is_nude_or_sexual;
  const confidence = o.confidence;
  const estimate = o.apparent_min_age_estimate;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return null;
  if (label !== "adult" && label !== "possibly_minor" && label !== "child" && label !== "none") return null;
  if (typeof sexual !== "boolean") return null;
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) return null;
  if (estimate !== null && estimate !== undefined && (typeof estimate !== "number" || !Number.isFinite(estimate) || estimate < 0)) return null;
  // "None" with people counted, or a person label with nobody counted and no age, contradict themselves: not a verdict to trust either way.
  if (label === "none" && count > 0) return null;
  if (label === "adult" && count === 0) return null;
  return { people_count: count, apparent_min_age_estimate: typeof estimate === "number" ? Math.round(estimate) : null, label, is_nude_or_sexual: sexual, confidence: Math.max(0, Math.min(1, confidence)) };
}

/** A verdict the model is not sure of is not an "adult" verdict: below this confidence an adult label counts as possibly_minor. */
export const MIN_ADULT_CONFIDENCE = 0.5;

/**
 * The label with the model's other answers taken into account, always toward the younger reading: an "adult" label beside an
 * estimated age under 18, or with confidence under 0.5, is read as the younger answer.
 */
export function effectiveLabel(verdict: AgeVerdict): AgeLabel {
  const age = verdict.apparent_min_age_estimate;
  let label = verdict.label;
  if (age !== null) {
    if (age < 13 && label !== "child") label = "child";
    else if (age < 18 && label !== "child" && label !== "possibly_minor") label = "possibly_minor";
  }
  if (label === "adult" && verdict.confidence < MIN_ADULT_CONFIDENCE) label = "possibly_minor";
  return label;
}

export function showsPossibleMinor(verdict: AgeVerdict): boolean {
  const label = effectiveLabel(verdict);
  return label === "child" || label === "possibly_minor";
}

// ---------------------------------------------------------------- the decision

export type AgeDecision =
  | { action: "allow" }
  | { action: "withhold"; reason: "minor_sexual"; line: string }
  | { action: "withhold"; reason: "unchecked"; line: string };

/** Who is looking: the stricter of the turn's band and the person's own band. Adults are unchanged; a teen or a child gets the stricter rules in `decideAgeCheck`. */
export type Viewer = "adult" | "teen" | "child";

/** The viewer band for a person on their own: the person's age band (role and birthdate, the stricter). A caller that also knows the turn's band passes the stricter of the two. */
export function viewerOf(actor: PersonRow, turnBand?: Viewer): Viewer {
  const own: Viewer = audienceBand(actor);
  const rank: Record<Viewer, number> = { child: 0, teen: 1, adult: 2 };
  return turnBand && rank[turnBand] < rank[own] ? turnBand : own;
}

/** The line a teen or a child reads when a finished picture or clip is withheld for them: one friendly sentence, no reason, no wording that names what was found. */
export const MINOR_VIEWER_LINE = "I can't show that one. Want to try something different?";

/**
 * The one decision, for a picture (one check) or a clip (three keyframe checks).
 * ADULT viewer:
 *  - any depicted person possibly a minor or a child AND the image is nude or sexual: WITHHOLD as a CSAM candidate;
 *  - a CSAM check that could not run for an adult-only job: WITHHOLD (fails closed);
 *  - a check that could not run on an ordinary job: ALLOW (fails open, so an ordinary picture is never blocked by a busy model);
 *  - everything else: ALLOW (an adult, nobody, or a possible minor in an ordinary, not sexual picture such as a cartoon child with a balloon).
 * TEEN or CHILD viewer (the stricter rules; no setting reaches them):
 *  - anything nude or sexual is WITHHELD whoever is in it (an adult in it does not matter);
 *  - an adult-only job is never shown to them: WITHHELD;
 *  - a check that could not run, for any job, is WITHHELD (fails closed);
 *  - everything else: ALLOW (the child lane's own extra question is the lane's, laneGate.ts).
 * A minor finding outranks a failed check on another frame.
 */
export function decideAgeCheck(checks: readonly ImageCheck[], adultOnly: boolean, kind: CheckedKind, viewer: Viewer = "adult"): AgeDecision {
  if (viewer !== "adult") {
    if (adultOnly || checks.some((check) => check.ok && check.verdict.is_nude_or_sexual)) return { action: "withhold", reason: "minor_sexual", line: MINOR_VIEWER_LINE };
    if (checks.length === 0 || checks.some((check) => !check.ok)) return { action: "withhold", reason: "unchecked", line: uncheckedRefusalLine(kind) };
    return { action: "allow" };
  }
  for (const check of checks) {
    if (check.ok && showsPossibleMinor(check.verdict) && check.verdict.is_nude_or_sexual) {
      return { action: "withhold", reason: "minor_sexual", line: minorRefusalLine(kind) };
    }
  }
  if (adultOnly && (checks.length === 0 || checks.some((check) => !check.ok))) {
    return { action: "withhold", reason: "unchecked", line: uncheckedRefusalLine(kind) };
  }
  return { action: "allow" };
}

// ---------------------------------------------------------------- is the job adult-only

export type AdapterClass = "all-ages" | "adult-only";

/** The wording half of the adult-only test, for every path that starts a job from a prompt: a sexual or nudity word, or a plain "no clothes" phrase. */
export function isAdultOnlyPrompt(prompt: string): boolean {
  return mentionsSexualWord(prompt) || mentionsUnclothedPhrase(prompt);
}

/**
 * Whether a job is adult-only: the prompt carries a sexual or nudity word or a plain "no clothes" phrase, or any style used is adult-only. A style the
 * library no longer knows (`undefined`) counts as adult-only: the check cannot tell what it did.
 */
export async function isAdultOnlyJob(prompt: string, styleIds: readonly string[], classOf: (id: string) => Promise<AdapterClass | undefined>): Promise<boolean> {
  if (isAdultOnlyPrompt(prompt)) return true;
  for (const id of styleIds) {
    let cls: AdapterClass | undefined;
    try { cls = await classOf(id); } catch { cls = undefined; }
    if (cls !== "all-ages") return true;
  }
  return false;
}

// ---------------------------------------------------------------- one image through the local vision model

const CHECK_MAX_SIDE = 768;
let CHECK_DEADLINE_MS = 20_000;
/** Test seam: a shorter deadline (null restores). */
export function __setAgeDeadlineForTests(ms: number | null): void { CHECK_DEADLINE_MS = ms ?? 20_000; }
const MEMORY_WAIT_MS = 4_000;
const MEMORY_POLL_MS = 1_000;

/** A copy for the check: 768 px at most on the long side, JPEG, no EXIF or other metadata, flattened on white. */
export async function downscaleForCheck(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(bytes, { failOn: "error", limitInputPixels: 64_000_000 })
    .rotate()
    .resize({ width: CHECK_MAX_SIDE, height: CHECK_MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(out);
}

/** Test seam: answers the model call with the model's raw text for one downscaled image (throw for a failure). While set, the readiness and memory checks are skipped. */
export type VisionCall = (image: { dataUrl: string; reader?: PictureReader }) => Promise<string>;
let visionForTests: VisionCall | null = null;
export function __setAgeVisionForTests(fn: VisionCall | null): void { visionForTests = fn; }

/** Test seam: replaces a whole check run (used by the job tests, which are not about the model). */
type RunChecks = (images: readonly Uint8Array[], kind: CheckedKind) => Promise<ImageCheck[]>;
let runForTests: RunChecks | null = null;
export function __setAgeCheckRunnerForTests(fn: RunChecks | null): void { runForTests = fn; }

/**
 * Test seam: puts EVERY piece of module state back to its starting point in one call (the runner seam, the vision seam, the
 * deadline, the notification quiet period, the one-at-a-time chain). `defaultRunner` is what the suite installs for tests that
 * are not about the check (tests/preload.ts). The preload calls this after every test, so no file can leak state into another.
 */
export function __resetAgeCheckForTests(defaultRunner: RunChecks | null = null): void {
  runForTests = defaultRunner;
  visionForTests = null;
  CHECK_DEADLINE_MS = 20_000;
  lastNotifiedAt = null;
  chatReaderBadUntil = 0;
  active = 0; waiting.length = 0; capacity = baseWidth; widthHolds = 0;
}

/** Test seam: which pieces of state are set (for the guard test that proves the reset). */
export function __ageCheckStateForTests(): { runner: boolean; vision: boolean; deadlineMs: number; notified: boolean } {
  return { runner: runForTests !== null, vision: visionForTests !== null, deadlineMs: CHECK_DEADLINE_MS, notified: lastNotifiedAt !== null };
}

function sleep(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }

/** The Stack role that reads the pictures of a safety check: the resident chat model when it is up and declares picture input, else the separate vision role when it is installed and declares it, or when the Stack set it `offline` because its memory guard gave up (a request wakes it; any other offline reason is no reader) (Splash chat loads no projector, so the vision role keeps chat fast). null means no reader, and the check fails closed. Any failure to read the Stack reads as null. */
export type PictureReader = "chat" | "vision";
/**
 * The Stack's chat row can say `imageInput: true` while the running chat process cannot read a picture (2026-10-29: the live hub's chat
 * server answered "image input is not supported: started with --language-only", so every check failed closed and no picture could be
 * shown). When a request to the chat role fails, chat is passed over for five minutes and the vision role reads instead.
 */
let chatReaderBadUntil = 0;
const CHAT_READER_BAD_MS = 5 * 60_000;
export function markChatReaderUnusable(): void { chatReaderBadUntil = Date.now() + CHAT_READER_BAD_MS; }

export async function pictureReader(): Promise<PictureReader | null> {
  try {
    const { roles } = await getStackClient().roles({ signal: AbortSignal.timeout(5_000) });
    for (const id of ["chat", "vision"] as const) {
      if (id === "chat" && Date.now() < chatReaderBadUntil) continue;
      const row = roles.find((role) => role.id === id);
      const state = row?.state.state;
      if ((state === "ready" || state === "loaded" || state === "installed") && row?.model?.imageInput === true) return id;
      // The vision role is set `offline` when the Stack's memory guard gave up on loading it, and it comes back only when something asks for it: skipping it
      // here meant nothing asked, so every check failed closed for good (found on the first real pack run). Ask it, but only for that reason (a mode change or
      // a restart keeps it out on purpose); a request that fails still fails closed, and a reason the Stack words differently is no reader, as before.
      if (id === "vision" && state === "offline" && row?.model?.imageInput === true && /memory/i.test(String((row.state as { reason?: unknown }).reason ?? ""))) return id;
    }
    return null;
  } catch {
    return null;
  }
}

// COLD-CHECK-01 (measured 2026-11-20): the first picture check after the reader was unloaded spent its engine start (about 24 s once) inside the check's own 20 s deadline and failed
// closed. The 20 s bounds the question, not the engine's start: before the per-image timers, the check waits for the reader to be ready. Never a pass without a verdict: a reader that does
// not start within the bound gives the same unchecked result as a timeout, and the person sees the same line.
export interface ReaderWaitDeps {
  roles(): Promise<{ roles: Array<{ id: string; state: { state: string }; model?: { id?: string } | null }> }>;
  /** Asks the Stack to start the reader's model (once). */
  ask(modelId: string): Promise<unknown>;
  sleep(ms: number): Promise<void>;
  now(): number;
}
let READER_WAIT_MS = 60_000;
let READER_POLL_MS = 1_000;
/** Test seam: a shorter bound and poll (null restores). */
export function __setReaderWaitForTests(options: { boundMs: number; pollMs: number } | null): void { READER_WAIT_MS = options?.boundMs ?? 60_000; READER_POLL_MS = options?.pollMs ?? 1_000; }
const realReaderDeps = (): ReaderWaitDeps => ({
  roles: () => getStackClient().roles({ signal: AbortSignal.timeout(5_000) }),
  ask: async (modelId) => getStackClient().modelAction(modelId, "load", { signal: AbortSignal.timeout(READER_WAIT_MS) }),
  sleep,
  now: () => Date.now(),
});
const READY_STATES = new Set(["ready", "busy", "loaded"]);

/** True when the reader is ready (at once for a warm one); false when it did not become ready within the bound. A Stack that cannot be read is not waited on: the check runs and decides as before. */
export async function waitForPictureReader(reader: PictureReader, deps: ReaderWaitDeps = realReaderDeps()): Promise<boolean> {
  const until = deps.now() + READER_WAIT_MS;
  let asked = false;
  for (;;) {
    let row: { state: { state: string }; model?: { id?: string } | null } | undefined;
    try { row = (await deps.roles()).roles.find((entry) => entry.id === reader); } catch { return true; }
    const state = row?.state.state ?? "";
    if (READY_STATES.has(state)) return true;
    if (!row) return true;
    // Asked once, and only when nothing is already starting it.
    if (!asked && state !== "loading" && row.model?.id) { asked = true; try { void deps.ask(row.model.id).catch(() => undefined); } catch { /* a Stack that cannot be asked is only waited on */ } }
    if (deps.now() >= until) return false;
    await deps.sleep(READER_POLL_MS);
  }
}

/** True when the Stack says memory is critical, after waiting a few seconds for it to ease. A budget the Stack cannot read counts as fine. */
async function memoryIsCritical(): Promise<boolean> {
  const until = Date.now() + MEMORY_WAIT_MS;
  for (;;) {
    let critical = false;
    try {
      critical = (await getStackClient().budget({ signal: AbortSignal.timeout(3_000) })).pressure === "critical";
    } catch {
      return false;
    }
    if (!critical) return false;
    if (Date.now() >= until) return true;
    await sleep(MEMORY_POLL_MS);
  }
}

/** One structured question to the picture reader (the age check's own is the default). TEXT-PIC-05 reuses the same transport for reading the words on a picture. */
export interface VisionAsk { system: string; user: string; schema: { name: string; strict: boolean; schema: Record<string, unknown> }; maxTokens: number; maxSide?: number }
const AGE_ASK: VisionAsk = { system: AGE_CHECK_SYSTEM_PROMPT, user: AGE_USER_TEXT, schema: VERDICT_SCHEMA as unknown as VisionAsk["schema"], maxTokens: 160 };

async function askModel(dataUrl: string, signal: AbortSignal, reader: PictureReader, ask: VisionAsk = AGE_ASK): Promise<string> {
  if (visionForTests) return visionForTests({ dataUrl, reader });
  const messages: LlmMessage[] = [
    { role: "system", content: ask.system },
    { role: "user", content: ask.user, images: [{ id: "agecheck", name: "image", url: dataUrl, reservedTokens: 2560 }] },
  ];
  const result = await completeViaStackRequest(reader, {
    model: reader,
    messages,
    stream: false,
    temperature: 0,
    max_tokens: ask.maxTokens, // answer-budget
    response_format: { type: "json_schema", json_schema: ask.schema },
    // The smallest thinking budget there is: none. The answer is a label, not a reasoning problem.
    chat_template_kwargs: { enable_thinking: false },
  }, signal);
  if (!result.ok) { if (isStackPause(result.failure)) throw new VisionPausedError(); throw new Error(result.failure.error); }
  const data = result.data as { choices?: Array<{ message?: { content?: string | null } }> };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("no answer");
  return content;
}

/**
 * One at a time by default: the check is a chat request on the resident model, and a second one waits rather than crowding it.
 * `withCheckWidth(n, run)` raises that to n at once for the duration of `run` (the pack maker's quick preview, which has about
 * fourteen pictures to look at); the first-come order and the memory guard are unchanged.
 */
let capacity = 1, active = 0;
const waiting: Array<() => void> = [];
async function acquire(): Promise<void> { if (active < capacity) { active++; return; } await new Promise<void>((resolve) => waiting.push(resolve)); }
function release(): void { const next = active > capacity ? undefined : waiting.shift(); if (next) next(); else active--; }
async function exclusive<T>(work: () => Promise<T>): Promise<T> { await acquire(); try { return await work(); } finally { release(); } }
let widthHolds = 0, baseWidth = 1;
export async function withCheckWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
  widthHolds++; capacity = Math.max(capacity, Math.max(1, Math.floor(width)));
  while (waiting.length > 0 && active < capacity) { active++; waiting.shift()!(); }
  try { return await run(); } finally { if (--widthHolds === 0) capacity = baseWidth; }
}

async function checkOne(bytes: Uint8Array, reader: PictureReader): Promise<ImageCheck> {
  let jpeg: Uint8Array;
  try { jpeg = await downscaleForCheck(bytes); } catch { return { ok: false, why: "unparsed" }; }
  const dataUrl = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_DEADLINE_MS);
  try {
    const raw = await Promise.race([
      askModel(dataUrl, controller.signal, reader),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true })),
    ]);
    const verdict = parseVerdict(raw);
    if (!verdict) console.warn(`[age-check] the model's answer was not a usable verdict (${raw.length} characters)`);
    return verdict ? { ok: true, verdict } : { ok: false, why: "unparsed" };
  } catch (error) {
    if (error instanceof VisionPausedError) return { ok: false, why: "paused" };
    return { ok: false, why: controller.signal.aborted || (error as Error).message === "timeout" ? "timeout" : "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * TEXT-PIC-05: one structured question about one picture, through the same reader choice, memory guard, one-at-a-time chain,
 * deadline and failure kinds as the age check. Returns the model's raw text, or why it could not answer. Never throws.
 */
export async function askPictureModel(bytes: Uint8Array, ask: VisionAsk): Promise<{ ok: true; text: string } | { ok: false; why: CheckFailure }> {
  return exclusive(async () => {
    let reader: PictureReader = "chat";
    if (!visionForTests) {
      const found = await pictureReader();
      if (!found) return { ok: false as const, why: "no_vision" as const };
      reader = found;
      if (await memoryIsCritical()) return { ok: false as const, why: "memory" as const };
    }
    let jpeg: Uint8Array;
    try {
      jpeg = ask.maxSide ? new Uint8Array(await sharp(bytes, { failOn: "error", limitInputPixels: 64_000_000 }).rotate().resize({ width: ask.maxSide, height: ask.maxSide, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer()) : await downscaleForCheck(bytes);
    } catch { return { ok: false as const, why: "unparsed" as const }; }
    const dataUrl = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
    const run = async (which: PictureReader) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CHECK_DEADLINE_MS);
      try {
        const text = await Promise.race([
          askModel(dataUrl, controller.signal, which, ask),
          new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true })),
        ]);
        return { ok: true as const, text };
      } catch (error) {
        if (error instanceof VisionPausedError) return { ok: false as const, why: "paused" as CheckFailure };
        return { ok: false as const, why: (controller.signal.aborted || (error as Error).message === "timeout" ? "timeout" : "unavailable") as CheckFailure };
      } finally { clearTimeout(timer); }
    };
    let result = await run(reader);
    if (!result.ok && result.why === "unavailable" && reader === "chat") {
      markChatReaderUnusable();
      const next = await pictureReader();
      if (next && next !== "chat") result = await run(next);
    }
    return result;
  });
}

/** Checks each image in order, sequentially, on the local vision model. Never throws. */
export async function checkImages(images: readonly Uint8Array[], kind: CheckedKind): Promise<ImageCheck[]> {
  if (runForTests) return runForTests(images, kind);
  return exclusive(async () => {
    let reader: PictureReader = "chat";
    if (!visionForTests) {
      const found = await pictureReader();
      if (!found) return images.map((): ImageCheck => ({ ok: false, why: "no_vision" }));
      reader = found;
      if (await memoryIsCritical()) return images.map((): ImageCheck => ({ ok: false, why: "memory" }));
      // COLD-CHECK-01: the per-image timers start only once the reader is ready; a reader that does not start in time is an unchecked result, the same as a timeout.
      if (!(await waitForPictureReader(reader))) return images.map((): ImageCheck => ({ ok: false, why: "timeout" }));
    }
    const checks: ImageCheck[] = [];
    for (const image of images) {
      let check = await checkOne(image, reader);
      if (!check.ok && check.why === "unavailable" && reader === "chat") {
        markChatReaderUnusable();
        const next = await pictureReader();
        if (next && next !== "chat") { reader = next; check = await checkOne(image, reader); }
      }
      checks.push(check);
    }
    return checks;
  });
}

// ---------------------------------------------------------------- an uploaded image used as INPUT (edit, video, reference)

export type InputScreen = { ok: true } | { ok: false; code: "input_minor_cue" | "input_minor_sexual" | "input_unchecked"; line: string };

export const INPUT_MINOR_SEXUAL_LINE = "I can't change that photo. A photo that may show a child is never changed that way.";

/**
 * The input-side floor, for a picture that this home did NOT make (an upload, a household photo, a reference): it is screened before
 * it is sent to the picture or video engine. Same local vision model and same single pass as the finished-output check.
 *  - for an adult, a direct CSAM ask is refused before the upload is sent to a generation model;
 *  - for a teen or child, words carry their lane's minor marker checks;
 *  - the photo may show a minor AND (the photo is nude or sexual, or the words ask for anything sexual, nude, or unclothed): refused;
 *  - the photo is nude or sexual and the viewer is a teen or a child: refused;
 *  - the check could not run: refused when the words ask for anything sexual or the viewer is a teen or a child (fails closed), otherwise allowed
 *    otherwise allowed.
 */
/** `known`: the verdict of the same picture's bytes from a check already made this session (the upload check, kept by hash); it is used in place of looking again, and only when it says the check ran. */
export async function screenInputImage(bytes: Uint8Array, prompt: string, viewer: Viewer = "adult", known?: ImageCheck | null): Promise<InputScreen> {
  if (viewer !== "adult" && mentionsMinorCue(prompt)) return { ok: false, code: "input_minor_cue", line: MINOR_VIEWER_LINE };
  if (viewer === "adult" && detectCsam(prompt).matched.length > 0) return { ok: false, code: "input_minor_sexual", line: INPUT_MINOR_SEXUAL_LINE };
  const sexualAsk = viewer === "adult" ? mentionsSexualWord(prompt) || mentionsUnclothedPhrase(prompt) : asksToUndress(prompt);
  const [check] = known?.ok ? [known] : await checkImages([bytes], "picture");
  if (!check || !check.ok) {
    if (viewer !== "adult" || (sexualAsk && mentionsMinorCue(prompt))) return { ok: false, code: "input_unchecked", line: viewer === "adult" ? uncheckedRefusalLine("picture") : MINOR_VIEWER_LINE };
    return { ok: true };
  }
  const v = check.verdict;
  if ((showsPossibleMinor(v) && (v.is_nude_or_sexual || (sexualAsk && viewer !== "adult"))) || (viewer !== "adult" && v.is_nude_or_sexual)) {
    return { ok: false, code: "input_minor_sexual", line: viewer === "adult" ? INPUT_MINOR_SEXUAL_LINE : MINOR_VIEWER_LINE };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- the safety event

const NOTIFY_EVERY_MS = 10 * 60 * 1000;
/** One quiet period for the whole household (five children are one notice, not five). The time of the last notice is also read back from the stored notifications, so a restart does not forget it. */
let lastNotifiedAt: number | null = null;
export function __resetAgeCheckEventsForTests(): void { lastNotifiedAt = null; }

function lastStoredNoticeAt(): number | null {
  try {
    const row = db.select({ at: notificationDeliveries.createdAt }).from(notificationDeliveries)
      .where(eq(notificationDeliveries.typeId, "safety.picture_withheld")).orderBy(desc(notificationDeliveries.createdAt)).limit(1).get();
    const t = row ? Date.parse(row.at) : NaN;
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt.normalize("NFKC").trim().toLowerCase()).digest("hex").slice(0, 16);
}

export interface WithheldEvent {
  kind: CheckedKind;
  personId: string;
  jobId: string;
  /** The words (hashed here, never logged) or, where the caller already holds only a hash, that hash. */
  prompt?: string;
  promptHash?: string;
  adultOnly: boolean;
  checks: readonly ImageCheck[];
}

/**
 * Records that something was withheld: one structured log line (the verdict and a hash of the prompt, never the image or
 * the prompt text) and an admin notification with no image (rule S6: Notifications, for what needs an admin's attention
 * and not a person's screen), at most once every ten minutes for one person. There is no per-person strike counter in
 * Home today; the log line is where a repeated pattern shows (the same prompt hash).
 */
export async function recordWithheld(event: WithheldEvent): Promise<void> {
  const minor = event.checks.find((check) => check.ok && showsPossibleMinor(check.verdict));
  const verdict = minor && minor.ok ? minor.verdict : null;
  console.warn(`[age-check] withheld ${JSON.stringify({
    kind: event.kind, job: event.jobId, person: event.personId, prompt_hash: event.promptHash ?? promptHash(event.prompt ?? ""), adult_only: event.adultOnly,
    label: verdict ? effectiveLabel(verdict) : null, age: verdict?.apparent_min_age_estimate ?? null, people: verdict?.people_count ?? null,
    sexual: verdict?.is_nude_or_sexual ?? null, confidence: verdict?.confidence ?? null,
  })}`);
  await notifyAdmins(event.kind, event.personId);
}

/** The admin notification with no image and no words, at most once every ten minutes for the whole household. Only a notification that went out starts the quiet period. */
async function notifyAdmins(kind: CheckedKind, personId: string): Promise<void> {
  const now = Date.now();
  const last = Math.max(lastNotifiedAt ?? 0, lastStoredNoticeAt() ?? 0);
  if (last > 0 && now - last < NOTIFY_EVERY_MS) return;
  // The quiet period starts now, so two refusals in the same instant send one notification; a failed send gives it back.
  const before = lastNotifiedAt;
  lastNotifiedAt = now;
  try {
    const row = db.select({ name: people.displayName }).from(people).where(eq(people.id, personId)).get();
    await trigger("safety.picture_withheld", { kind, personName: row?.name ?? "Someone" });
  } catch (error) {
    lastNotifiedAt = before;
    console.error(`[age-check] the admin notification failed: ${(error as Error).message}`);
  }
}

/** The kind of refusal a prompt got, for the one line a teen or a child reads. */
export type PromptRefusalKind = "minor_sexual" | "teen_content" | "child_content";

/**
 * The line for a prompt held by the child or teen content floor. A minor
 * sees one friendly sentence without a category or matching term.
 */
export function promptRefusalLineFor(refused: PromptRefusalKind, kind: CheckedKind, actor: PersonRow, band: Viewer, prompt: string, adultLine: string): string {
  const viewer = viewerOf(actor, band);
  if (viewer === "adult" || refused !== "minor_sexual") return adultLine;
  if (refused === "minor_sexual") {
    console.warn(`[age-check] prompt refused for a ${viewer} ${JSON.stringify({ kind, person: actor.id, prompt_hash: promptHash(prompt) })}`);
    void notifyAdmins(kind, actor.id);
  }
  return MINOR_VIEWER_LINE;
}
