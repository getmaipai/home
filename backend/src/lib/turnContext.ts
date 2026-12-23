// CHAT-01 (docs/dev/session-a.md): one ephemeral turn context, the
// decision record's "One ephemeral turn context" (docs/dev.md,
// 2026-09-07) made real. Runtime views over existing records, built once
// per turn by the turn machine and read by both the prompt
// and the guards, never persisted and never a second record system.
// The point: the prompt's context message and guards.ts's GuardContext
// used to be assembled from the same retrieval results by two separate
// pieces of code that disagreed (the prompt capped memories three ways
// and the guard grounded on every candidate; the prompt showed one half
// of a recalled episode cut at 200 characters and the guard grounded
// both halves uncut; the profile, roster, summary and clock were in the
// prompt and grounded nothing). Here, selection is the render: an
// evidence item is included when the text the prompt shows for it
// survived every cap intact, and the guard input is derived from the
// included items alone.
import type { Surface } from "@/lib/turnShared";
import type { FusedScene } from "@/lib/scene";
import type { LlmMessage } from "@/lib/llm";
import type { GuardContext } from "@/lib/guards";
import type { PluginResult } from "@maipai/spec/interpreters/ts/recipe-interpreter.js";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import { shapeOf } from "@/lib/turnSignal";
import type { SubjectRef } from "@/lib/unknownNames";
import { bannedPhrasesFor } from "@/lib/replyConstraints";
import type { Source } from "@maipai/spec/gen/ts/source.js";
import { LICENCE_LABELS, canonicalPageUrl } from "@/lib/retrieval/referenceSources";
import { nextHlc } from "@/lib/hlc";
import type { SpeakerEvidence, PresentPerson } from "@/lib/turnShared";
import type { PersonRow } from "@/types";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { possibleMinor } from "@/lib/perception/personAttributes";
import { robotCompanionBand, stricterBand } from "@/lib/robotCompanion";
import type { SafetyResult } from "@maipai/spec/gen/ts/safety-result.js";

/** AGE-02(b): the child-band conversation floor. Subjects may carry the
 * roster role as ephemeral metadata supplied by the retired turn engine. */
export function worryingConversation(signal: TurnSignal, subjects: readonly (SubjectRef & { role?: string; utterance?: string })[], safety: Pick<SafetyResult, "notify_parent">): boolean {
  if (safety.notify_parent) return true;
  if (signal.age_band !== "child") return false;
  const cue = /\b(?:fighting|always fighting|shouting|yelling at|hurt me|hurts me|hit me|hits me|scared of|afraid of|bullied|bullying|bully|picks on me|pick on me|don't want to go home|hate going home|not eating|haven't eaten|don't eat|always alone|alone all the time|nobody's home|no one is home)\b/i;
  if (cue.test(subjects.map((s) => s.utterance ?? (s.type === "unresolved" ? s.surface_form : "")).join(" "))) return true;
  const aimedAtPerson = signal.target === "other" && ["moderate", "high"].includes(signal.emotion_intensity) && ["sadness", "fear", "anger"].includes(signal.expressed_emotion);
  if (!aimedAtPerson) return false;
  return subjects.some((subject) => (subject.type === "unresolved" && subject.provenance !== "roster") || ["owner", "admin", "adult"].includes(subject.role ?? ""));
}


export function effectiveBand(surface: Surface, actor: PersonRow, speakerEvidence: SpeakerEvidence | null | undefined, now: Date, deviceId?: string): { band: AgeBand; basis: "identified_profile" | "unknown_speaker_default" } {
  // SOCIAL-ROBUST-02 (R5): only a confirmed match, or the signed-in account, names a robot speaker. A claimed name, a tentative voice or a face seen
  // but not heard is the unknown speaker, so a spoken claim or a half match never opens memory, a band or a parked yes.
  const named = !!speakerEvidence && speakerEvidence.person === actor.id && speakerEvidence.basis !== "claimed" && speakerEvidence.basis !== "unknown" && (speakerEvidence.basis === "signed_in" || speakerEvidence.level === "confirmed");
  const unknownRobot = surface === "robot" && !named;
  // ROBOT-COMPANION-01 (owner's ruling, 2026-10-21): a robot with a companion assigned takes the companion's type for an unknown speaker; a
  // robot with none keeps the child result. A speaker the robot names gets the stricter of their own band and the companion's type.
  // Anonymity (the basis) is unchanged, so memory access stays closed to an unknown speaker.
  const companion = surface === "robot" ? robotCompanionBand(deviceId) : null;
  if (unknownRobot) return { band: deviceId && possibleMinor(deviceId, now.getTime()) ? "child" : companion ?? "child", basis: "unknown_speaker_default" };
  const own = speakerAgeBand(actor, now);
  return { band: companion ? stricterBand(own, companion) : own, basis: "identified_profile" };
}

/** Section 6: sensitive records are allowed on the robot only when the
 * body confirms the speaker and confirms that the speaker is alone. An
 * empty or missing present list means the body said nothing, so nothing
 * sensitive is said; switching it off withholds sensitive records entirely
 * rather than guessing. */
export function sensitiveAllowed(surface: Surface, speakerEvidence: SpeakerEvidence | null | undefined, present: readonly PresentPerson[] | null | undefined, actorId: string, scene?: FusedScene | null, voiceDisagreed = false): boolean {
  if (voiceDisagreed && (surface === "chat" || surface === "phone")) return false;
  const scenePeople = scene?.people ?? [];
  const otherPresent = scenePeople.some((person) => person.person_id !== actorId);
  if ((surface === "chat" || surface === "phone") && otherPresent) return false;
  if (["tv", "overlay", "pod"].includes(surface)) {
    const actorIsSpeaker = scene?.speaker?.person === actorId && scene.speaker.level === "confirmed" && ["face", "voice", "voice_and_face", "signed_in"].includes(scene.speaker.basis);
    if (!actorIsSpeaker || !scene?.alone || !scene.alone_observed || scenePeople.length > 0) return false;
  }
  if (surface !== "robot") return true;
  const confirmedSpeaker = speakerEvidence?.person === actorId && speakerEvidence.level === "confirmed";
  const signedInSpeaker = speakerEvidence?.person === actorId && speakerEvidence.basis === "signed_in";
  const alone = present?.length === 1 && present[0]?.person === actorId && present[0]?.level === "confirmed";
  return (confirmedSpeaker || signedInSpeaker) && alone;
}

/** The record's kinds, plus `episode`: JOIN-01's recalled turns postdate
 * the record, ground a reply the way a memory line does, and are held
 * apart by the guard (never an `unrelated_recall` candidate). */
export type EvidenceKind = "user_assertion" | "memory" | "profile" | "summary" | "household" | "clock" | "episode" | "package_result";

export interface TurnEvidence {
  /** Deterministic within the turn (`memory:<record id>`, `clock`, ...),
   * never a source of truth. */
  id: string;
  kind: EvidenceKind;
  /** What the item asserts, the text the guards ground on. */
  text: string;
  /** The exact text the prompt renders for it; inclusion means this
   * survived the render intact. */
  rendered: string;
  sourceId?: string;
  entityIds: string[];
}

/** CHAT-15: why a proposed call was never run. `not_offered`: a tool
 * the model was not shown; `over_cap`: beyond the two-call cap, in
 * model order; `duplicate`: the same wire call id twice; `malformed`:
 * arguments that are not an object; `invalid_args`: the package's own
 * schema refused them (checked for the whole batch before anything
 * runs or asks); `blocked_by_confirmation`: a companion of a
 * consequential proposal, which asks once and executes none of the
 * batch; `unconfirmed`: a confirmation dropped after two unclear
 * answers; `trailing`: a tool call a streamed reply proposed after it
 * had already spoken, which nothing runs (CHAT-17 owns the retry). */
export type RejectedReason = "not_offered" | "over_cap" | "duplicate" | "malformed" | "invalid_args" | "blocked_by_confirmation" | "unconfirmed" | "trailing";

/** What a spec Source record needs from a package result, kept on the
 * outcome so CHAT-16 emits `sources` straight from retained outcomes:
 * one store, no second table for citations. Filled when the result
 * carries a title (its `data` or `article`); a lookup with no page
 * (the weather) has none and cites its package by id. */
export interface OutcomeSource {
  kind?: "web" | "model_knowledge" | "reference";
  title: string;
  url?: string;
  site?: string;
  snippet?: string | null;
  /** KS-02F-BE: an offline-library (reference) source also carries these. */
  licence?: NonNullable<Source["licence"]>;
  snapshot_date?: string;
  local_path?: string;
}

const REFERENCE_PREFIX = "/api/reference/";

function isIsoDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** The Home proxy path of a library page: /api/reference/<book>/<one or more path segments>. */
export function isReferenceUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.startsWith(REFERENCE_PREFIX)) return false;
  const parts = url.slice(REFERENCE_PREFIX.length).split("/");
  if (parts.length < 2) return false;
  return parts.every((part) => {
    if (part.length === 0 || part.trim() !== part || part === "..") return false;
    if ([...part].some((ch) => ch === "?" || ch === "#" || ch === " " || ch === "\t" || ch === "\n")) return false;
    try { return decodeURIComponent(part) !== ".."; } catch { return false; }
  });
}

/** The reference fields of a lookup row or outcome source, or null when it is not one
 * or its book has no public page template. `url` is the canonical public page,
 * `local_path` the Home proxy path (a retained outcome source already carries it). */
export function referenceFields(raw: { url?: unknown; local_path?: unknown; kind?: unknown; source_label?: unknown; site?: unknown; licence?: unknown; snapshot_date?: unknown }): { url: string; local_path: string; site: string; licence?: NonNullable<Source["licence"]>; snapshot_date?: string } | null {
  const proxy = isReferenceUrl(raw.local_path) ? raw.local_path : raw.url;
  if (raw.kind !== "reference" || !isReferenceUrl(proxy)) return null;
  const [book, ...rest] = proxy.slice(REFERENCE_PREFIX.length).split("/");
  let url: string | null;
  try {
    const segments = rest.map(decodeURIComponent);
    // A decoded "/" or "." would change which page the canonical url names.
    if (segments.some((s) => s.includes("/") || s === ".")) return null;
    url = canonicalPageUrl(decodeURIComponent(book!), segments.join("/"));
  } catch { return null; }
  if (!url) return null;
  const label = typeof raw.source_label === "string" && raw.source_label.trim() ? raw.source_label.trim() : typeof raw.site === "string" && raw.site.trim() ? raw.site.trim() : null;
  if (!label) return null;
  const licence = typeof raw.licence === "string" && Object.hasOwn(LICENCE_LABELS, raw.licence) ? (raw.licence as NonNullable<Source["licence"]>) : undefined;
  const snapshot = typeof raw.snapshot_date === "string" && isIsoDate(raw.snapshot_date) ? raw.snapshot_date : undefined;
  return { url, local_path: proxy, site: label, ...(licence ? { licence } : {}), ...(snapshot ? { snapshot_date: snapshot } : {}) };
}

/** CHAT-16 K3: fixed provenance questions are answered from retained outcomes. */
export function asksHowKnown(utterance: string): boolean {
  return /^(?:\s*)(?:how do you know(?: that)?|where did that come from|are you sure|did you make that up|source\?)\s*[.!?]*\s*$/i.test(utterance);
}

/** Why a tool run did not give the model anything (rule 6): the five kinds. */
export type FailureKind = "unavailable" | "timed_out" | "errored" | "bad_arguments" | "found_nothing";

/** CHAT-15: one record per package call a turn proposed, ran, parked
 * or rejected, whichever path produced it (the model's tool calls, a
 * literal or fuzzy winner, an answered confirmation or ask, a
 * household command). Retained on the turn row (`conversation_turns.
 * outcomes`) and read back per conversation; never a memory record. */
export interface ToolExecutionOutcome {
  callId: string;
  packageId: string;
  status: "succeeded" | "failed" | "pending" | "rejected";
  /** Only with status `rejected`. */
  reason?: RejectedReason;
  /** The exact arguments the call was bound to (a rejected call's as
   * proposed), so a confirmation binds to these and nothing else. */
  args?: Record<string, unknown>;
  /** Which path produced it: the model's tool call, the deterministic
   * floor (a pattern or a fuzzy match), an answered confirmation or
   * ask, a household command, or LOOKUP-02's forced lookup (the
   * engine's choice, never the model's, so a log can tell them apart). */
  via?: "tool_call" | "pattern" | "confirm" | "ask" | "command" | "forced";
  /** When the outcome was resolved (ISO 8601), the fetched time a
   * citation shows. */
  at?: string;
  result?: PluginResult;
  errorCode?: string;
  /** RESEARCH-QUERY-02: the search ran without a name or year from the model's memory that nothing had shown yet. */
  queryRewritten?: boolean;
  /** LOOP-LADDER-01: this call was seen this way before (its third or fourth time), so its tool message to the model carries
   * the ladder's note. Never shown to the person and never stored as a source. */
  loopNote?: boolean;
  /** THIN-1E: how long the call ran, for the admin error detail. */
  durationMs?: number;
  /** Safe for the household; never a developer diagnostic. A failed tool run
   * sets no `userMessage` any more: it sets `failureKind` and `detail`. */
  userMessage?: string;
  /** T5/R2 (rule 6): why a tool run failed, as one of five fixed kinds. The
   * only thing about a failure the model or a client is ever told. */
  failureKind?: FailureKind;
  /** T5/R2 (rule 6): the raw error text of a failed tool run, for an admin's
   * details view (THIN-1E) only. Stored on the outcome record; no prompt,
   * wire event, reply or composer builder reads it. */
  detail?: string;
  source?: OutcomeSource;
  sources?: Source[];
}

/** ATT-01c: the bounded, retained input to COMP-01's document builder.
 * Chunks carry only file identity, page and extracted text. The
 * composer adds a source id when it turns them into a details artifact.
 * STORE-SPEC-01: field renamed from attachment_id to file_id, matching
 * turn-artifact.schema.json's own document section rename. */
export interface DocumentChunk {
  file_id: string;
  page: number;
  text: string;
}

export interface DocumentOutcome {
  type: "document";
  file_id: string;
  chunks: DocumentChunk[];
}

/** Stamps the time and, from a succeeded result, the citation fields,
 * so every producer records the same shape. */
export function outcomeOf(partial: Omit<ToolExecutionOutcome, "at"> & { at?: string }): ToolExecutionOutcome {
  const source = partial.source ?? (partial.status === "succeeded" && partial.result ? sourceFromResult(partial.result) : undefined);
  const sources = partial.status === "succeeded" && partial.result ? sourcesFromRows(partial.result.data && typeof partial.result.data === "object" ? (partial.result.data as { rows?: unknown }).rows : undefined) : [];
  return { ...partial, at: partial.at ?? new Date().toISOString(), ...(source ? { source } : {}), ...(sources.length ? { sources } : {}) };
}

/** CHAT-16 (K2): what a retained result says, as one text: its reply,
 * its rows' titles and snippets, its other data fields. The composer's
 * tool message carries the same content as JSON; this is the text the
 * guards ground a composed reply on. */
export function outcomeText(outcome: Pick<ToolExecutionOutcome, "result" | "userMessage" | "packageId">): string {
  const parts: string[] = [];
  if (outcome.result?.reply?.text) parts.push(outcome.result.reply.text);
  // start_project's result.reply.text is already a complete sentence; its
  // result.data (projectId, title, stepCount, estimatedSeconds) is API-only
  // bookkeeping that must never be appended to spoken text. The canonical
  // constant is START_PROJECT_TOOL_ID in backend/src/lib/projects/tool.ts;
  // we use the literal string here to avoid a circular import (that file
  // already imports outcomeOf/ToolExecutionOutcome from this one).
  if (outcome.packageId === "start_project") {
    if (outcome.userMessage) parts.push(outcome.userMessage);
    return parts.join(" ");
  }
  const data = outcome.result?.data;
  if (data && typeof data === "object") {
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (key === "chunks" && Array.isArray(value) && (data as Record<string, unknown>).type === "document") {
        for (const chunk of value.slice(0, 32)) {
          if (!chunk || typeof chunk !== "object") continue;
          const text = (chunk as { text?: unknown }).text;
          if (typeof text === "string" && text.trim()) parts.push(text.slice(0, 4000));
        }
      } else if (key === "rows" && Array.isArray(value)) {
        for (const row of value.slice(0, 8)) {
          if (!row || typeof row !== "object") continue;
          const { title, snippet } = row as { title?: unknown; snippet?: unknown };
          if (typeof title === "string") parts.push(title);
          if (typeof snippet === "string") parts.push(snippet);
        }
      } else if (key === "page" && value && typeof value === "object") {
        const page = value as { title?: unknown; text?: unknown; sections?: unknown };
        if (typeof page.title === "string") parts.push(page.title);
        if (typeof page.text === "string") parts.push(page.text.slice(0, 8_000));
        if (Array.isArray(page.sections)) {
          for (const section of page.sections.slice(0, 8)) {
            if (!section || typeof section !== "object") continue;
            const heading = (section as { heading?: unknown }).heading;
            const text = (section as { text?: unknown }).text;
            if (typeof heading === "string") parts.push(heading);
            if (typeof text === "string") parts.push(text);
          }
        }
      } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        parts.push(`${key}: ${value}`);
      }
    }
  }
  if (outcome.userMessage) parts.push(outcome.userMessage);
  return parts.join(" ");
}

/** CHAT-16 (K2): the outcomes a composition phrases join the turn's
 * evidence as `package_result`, included, before the composed text is
 * guarded: a composed line that says what the rows say is grounded, as
 * a package's own reply always was by skipping the guards. Once per
 * call id. */
export function groundOutcomes(ctx: TurnContext, outcomes: readonly ToolExecutionOutcome[]): void {
  for (const o of outcomes) {
    if (o.status !== "succeeded") continue;
    const id = `package:${o.callId}`;
    if (ctx.evidence.some((e) => e.id === id)) continue;
    const text = outcomeText(o);
    if (!text) continue;
    ctx.evidence.push({ id, kind: "package_result", text, rendered: text, entityIds: [] });
    if (!ctx.includedEvidenceIds.includes(id)) ctx.includedEvidenceIds.push(id);
  }
}

export function sourcesFromRows(rows: unknown): Source[] {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 8).flatMap((raw): Source[] => {
    if (!raw || typeof raw !== "object" || typeof (raw as any).title !== "string" || typeof (raw as any).url !== "string") return [];
    if ((raw as any).kind === "reference") {
      const ref = referenceFields(raw as any);
      if (!ref || !(raw as any).title.trim()) return [];
      return [{ id: `src-${Math.random().toString(36).slice(2, 12)}`, kind: "reference", title: (raw as any).title.trim(), url: ref.url, site: ref.site, snippet: typeof (raw as any).snippet === "string" ? (raw as any).snippet : null, source: "websearch", created_at: new Date().toISOString(), hlc: nextHlc(), ...(ref.licence ? { licence: ref.licence } : {}), ...(ref.snapshot_date ? { snapshot_date: ref.snapshot_date } : {}), local_path: ref.local_path }];
    }
    try { const u = new URL((raw as any).url); if (u.protocol !== "http:" && u.protocol !== "https:") return []; u.username = ""; u.password = ""; u.hash = ""; const now = new Date().toISOString(); return [{ id: `src-${Math.random().toString(36).slice(2, 12)}`, kind: "web", title: (raw as any).title, url: u.toString(), site: u.hostname.replace(/^www\./, ""), snippet: typeof (raw as any).snippet === "string" ? (raw as any).snippet : null, source: "websearch", created_at: now, hlc: nextHlc() }]; } catch { return []; }
  });
}

function sourceFromResult(result: PluginResult): OutcomeSource | undefined {
  const candidates = [result.data, (result as { article?: unknown }).article].filter((c): c is Record<string, unknown> => !!c && typeof c === "object");
  for (const c of candidates) {
    const title = typeof c.title === "string" && c.title.trim() ? c.title.trim() : null;
    if (!title) continue;
    const ref = c.kind === "reference" ? referenceFields(c) : null;
    if (ref) return { kind: "reference", title, url: ref.url, site: ref.site, snippet: typeof c.snippet === "string" ? c.snippet : null, ...(ref.licence ? { licence: ref.licence } : {}), ...(ref.snapshot_date ? { snapshot_date: ref.snapshot_date } : {}), local_path: ref.local_path };
    const url = typeof c.url === "string" && /^https?:\/\//.test(c.url) ? c.url : undefined;
    let site = typeof c.site === "string" && c.site.trim() ? c.site.trim() : undefined;
    if (!site && url) {
      try {
        site = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        site = undefined;
      }
    }
    const snippet = typeof c.snippet === "string" ? c.snippet : typeof c.extract === "string" ? c.extract : null;
    return { title, ...(url ? { url } : {}), ...(site ? { site } : {}), snippet };
  }
  return undefined;
}

export interface TurnIntent {
  /** Defaults to `chat`; reads ROUTE-01's shape (a question is a lookup,
   * a command an action), never recomputed here. CHAT-13 refines it. */
  kind: "chat" | "lookup" | "action" | "clarify";
  query: string;
  subjectEntityIds: string[];
  /** Only for a case-insensitive "in detail", "detailed explanation" or
   * "step by step" (CHAT-12 reads it for the output reserve). */
  explicitDetailedAnswer: boolean;
}

export interface FrozenPersona {
  id: string;
  displayName: string;
  /** Borrowed for tone by the guards, never evidence. */
  examples: readonly string[];
}

export interface TurnContext {
  turnId: string;
  conversationId: string;
  actorId: string;
  deviceId?: string;
  surface: Surface;
  utterance: string;
  /** The conversation window as sent, roles kept: assistant lines are
   * history, not evidence. */
  history: readonly LlmMessage[];
  evidence: TurnEvidence[];
  includedEvidenceIds: string[];
  offeredToolIds: string[];
  outcomes: ToolExecutionOutcome[];
  intent: TurnIntent;
  /** Frozen once per turn, so the prompt, the safety check and the
   * guards agree on who is speaking and when. */
  persona: FrozenPersona;
  ageBand: string;
  now: Date;
  locale: string;
  /** Display names and nicknames of the household, for the guard's
   * household-subject test. */
  roster: string[];
  /** ACT-01: the turn's frozen signal (the act, the emotion, the
   * clauses), computed before routing and never recomputed; the
   * router's and the guards' `UtteranceShape` is a projection of it
   * (turnSignal.ts's shapeOf()), so no consumer reads a second shape. */
  signal: TurnSignal;
  /** ASK-01 (SPEC-01's SubjectRef): what the turn is about, resolved
   * before the model runs by unknownNames.ts's resolver: a household
   * ref per name the hub knows (the entity), an unresolved ref per name
   * it does not, the previous turn's carried when this one names
   * nobody. An unresolved ref at confidence 0.8 was framed as household
   * by the person's own words (the engine asks); 0.4 is a bare proper
   * noun (no ask). CHAT-13's stack grows from here. */
  subjects: SubjectRef[];
  /** LOOKUP-02's set: the subjects were carried from the last turn (the
   * utterance named nobody), so a household one stands a lookup down
   * only when the utterance refers back with a pronoun. */
  subjectsCarried?: boolean;
}

/** ASK-01: the household-framed unknown names on the turn, for the
 * context line, the ask and the guards: the unresolved refs the
 * resolver marked framed (confidence 0.8) with no noun settling their
 * kind ("my friend Nadia" is not unknown to the guards either; the
 * guards' and the context line's notion of unknown is one, a review). */
export function framedUnknownNames(ctx: { subjects: readonly SubjectRef[] }): string[] {
  return ctx.subjects.filter((s): s is Extract<SubjectRef, { type: "unresolved" }> => s.type === "unresolved" && s.confidence >= 0.8 && s.candidate_kinds.length === 0).map((s) => s.surface_form);
}

/** ACT-01: per-stage timings for the `[turn]` line and the bench
 * header, so a first-text budget is a measured row. `signal_us` is the
 * classifier's own cost in microseconds (the design's claim, printed);
 * `subjects_ms` is CHAT-13's slot, null until it fills it. */
export interface TurnTimings {
  signal_us: number;
  routing_ms: number;
  recall_ms: number;
  prompt_ms: number;
  first_token_ms: number | null;
  finalize_ms: number;
  retries: number;
  subjects_ms: number | null;
}

export function emptyTimings(): TurnTimings {
  return { signal_us: 0, routing_ms: 0, recall_ms: 0, prompt_ms: 0, first_token_ms: null, finalize_ms: 0, retries: 0, subjects_ms: null };
}

export function intentFor(utterance: string, signal: TurnSignal): TurnIntent {
  const shape = shapeOf(signal, utterance);
  return {
    kind: shape === "question" ? "lookup" : shape === "command" ? "action" : "chat",
    query: utterance,
    subjectEntityIds: [],
    explicitDetailedAnswer: [// rule: constraint.length (docs/plans/turn-machine-state-record-2026-09-22.md, lookup rules, cd851a1d06)
      /\bin detail\b/i, /\bdetailed explanation\b/i, /\bstep by step\b/i].some((re) => re.test(utterance)),
  };
}

/** Sets `includedEvidenceIds` to the items whose rendered text appears
 * intact in the context message the model will actually see: the rule
 * the turn machine's `actuallyInjected` already applied to memory bullets
 * (a section cap or the outer budget can drop or cut a line), applied to
 * every kind. The utterance is always included. */
export function markIncluded(ctx: TurnContext, contextMessage: string): void {
  ctx.includedEvidenceIds = ctx.evidence.filter((e) => e.kind === "user_assertion" || contextMessage.includes(e.rendered)).map((e) => e.id);
}

export function includedEvidence(ctx: TurnContext): TurnEvidence[] {
  const included = new Set(ctx.includedEvidenceIds);
  return ctx.evidence.filter((e) => included.has(e.id));
}

/** The guard input, from the included evidence alone. `sources` are the
 * memory lines (the `unrelated_recall` candidates); `episodes` the
 * recalled lines the prompt showed; `grounding` the profile, summary,
 * roster and clock facts the prompt showed and, CHAT-16, the package
 * results a composition phrases (a composed line restates what the
 * rows say for the question the search ran on, so it grounds and is
 * never an `unrelated_recall` candidate: that guard is for a memory
 * line copied to the wrong question); `history`
 * the window's user lines; `outcomes` the turn's tool outcomes, package
 * id and status, so an action claim is matched to the package family its
 * verb names (CHAT-04; a summary is a lossy aid, never proof of an
 * action; an assistant line and a persona example never become one). */
export function guardContextFrom(ctx: TurnContext): Omit<GuardContext, "personId"> {
  const included = includedEvidence(ctx);
  const ofKind = (...kinds: EvidenceKind[]) => included.filter((e) => kinds.includes(e.kind)).map((e) => e.text);
  return {
    utterance: ctx.utterance,
    history: ctx.history.filter((m) => m.role === "user").map((m) => m.content),
    sources: ofKind("memory"),
    episodes: ofKind("episode"),
    grounding: ofKind("profile", "summary", "household", "clock", "package_result"),
    outcomes: ctx.outcomes.map((o) => ({ packageId: o.packageId, status: o.status, ...(o.reason ? { reason: o.reason } : {}) })),
    personaExamples: ctx.persona.examples,
    roster: ctx.roster,
    shape: shapeOf(ctx.signal, ctx.utterance),
    // REG-01: the act for the statement rule.
    act: ctx.signal.primary_act,
    target: ctx.signal.target,
    repair: ctx.signal.repair,
    lookupServed: ctx.offeredToolIds.includes("websearch") && !householdFrame(ctx) && lookupRequest(ctx),
    previousReply: [...ctx.history].reverse().find((m) => m.role === "assistant")?.content,
    // ASK-01: the unknown names.
    unknownNames: framedUnknownNames(ctx),
    unresolvedNames: ctx.subjects.filter((s): s is Extract<SubjectRef, { type: "unresolved" }> => s.type === "unresolved").map((s) => s.surface_form),
    subjects: ctx.subjects,
    bannedPhrases: bannedPhrasesFor(ctx.conversationId),
  };
}

// rule: lookup.decided (docs/plans/turn-machine-state-record-2026-09-22.md, lookup rules, 2c3eaeec41)
const LOOKUP_REQUEST_RE = /\b(?:find|look up|look for|search|show me|pull up|get me|fetch|link|what(?:'s| is| are| was| were)|who(?:'s| is| was)|where(?:'s| is)|when(?:'s| is| does| did)|how (?:much|many|long|old|far)|which)\b/i;
const ACTION_REQUEST_RE = /\b(?:text|message|call|email|send|remind|add|set|turn (?:on|off)|lock|unlock|play|order|book|schedule|cancel|delete|remove)\b/i;
function lookupRequest(ctx: TurnContext): boolean {
  if (ACTION_REQUEST_RE.test(ctx.utterance)) return false;
  return shapeOf(ctx.signal, ctx.utterance) === "question" || LOOKUP_REQUEST_RE.test(ctx.utterance);
}

/** LOOKUP-02: whether the utterance is about the household (a roster
 * or registry name, or a first-person possessive with no world
 * subject), the same reading asksAboutHousehold() gives the lookup
 * paths; a world question is anything else. */
function householdFrame(ctx: TurnContext): boolean {
  const roster = ctx.roster.filter((n) => n.length > 1);
  // rule: lookup.household_subject (docs/plans/turn-machine-state-record-2026-09-22.md, lookup rules, 2c3eaeec41)
  return roster.some((name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(ctx.utterance)) || ctx.subjects.some((s) => s.type === "household");
}
