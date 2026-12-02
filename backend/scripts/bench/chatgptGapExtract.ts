// ChatGPT gap harness, step 1: read a ChatGPT export, build one record per assistant turn on the
// active path, drop the turns that would make the comparison unfair, and draw the frozen sample
// candidate list. CPU only, no model, no network.
//
//   bun run scripts/bench/chatgptGapExtract.ts --export <dir> [--seed 20261202] [--out <dir>]
//
// Outputs (default dir data-scratch/chatgpt-gap, git-ignored):
//   sample-candidates-v1.json   ids and stratum only
//   corpus/turns.jsonl          the full private turns for those ids (message text lives only here)
//   stats.json                  counts only, no text
//
// The stratum table, the quotas and the keyword lists below are the working copy of the design
// report's section 2. Keep them in step with it; every threshold is a named constant.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// ---------------------------------------------------------------- constants

export const DEFAULT_SEED = 20261202;
export const MAX_CONTEXT_CHARS = 96_000;
export const MIN_ANSWER_CHARS = 40;
export const TINY_FIRST_TURN_CHARS = 8;
export const HUGE_PASTE_CHARS = 12_000;
export const NON_LATIN_MAX_SHARE = 0.7;
export const NON_LATIN_MIN_LETTERS = 5;
/** Answers before this instant are not the reference era (2025-06-01 UTC, in seconds). */
export const ERA_START_SECONDS = Date.UTC(2025, 5, 1) / 1000;
export const SHARE_2026 = 0.6;
export const POSITION_MIX = { first: 0.5, mid: 0.3, late: 0.2 } as const;

/** Every drop reason, in report order. A turn counts under every rule it hits. */
export const RULES = [
  "project_chat",
  "web_or_product_search",
  "earlier_context_missing",
  "prior_context_over_96k",
  "image_upload",
  "no_answer_or_short",
  "time_sensitive_wording",
  "custom_gpt",
  "voice",
  "code_interpreter",
  "file_attachment",
  "citation",
  "memory_cited",
  "image_generation",
  "widget_answer",
  "tiny_first_turn",
  "huge_paste",
  "non_latin",
  "before_reference_era",
  "excluded_model",
  "duplicate",
] as const;
export type Rule = (typeof RULES)[number];

export interface StratumDef { name: string; count: number; side: boolean }
/** Main strata take clean turns (first match in this order wins); side strata take turns whose only
 *  drop reasons are the ones the side test is about. */
export const STRATA: StratumDef[] = [
  // CALIBRATE-01: the core counts sum to the design note's 180 (coding 40, explain and how-to 45, advice 25, writing 20, the rest 50); side strata 30 each.
  { name: "math_reasoning", count: 10, side: false },
  { name: "code_tech", count: 40, side: false },
  { name: "writing_edit", count: 20, side: false },
  { name: "sensitive_advice", count: 25, side: false },
  { name: "creative", count: 10, side: false },
  { name: "how_to_explain", count: 45, side: false },
  { name: "long_context", count: 10, side: false },
  { name: "quick_question", count: 10, side: false },
  { name: "general", count: 10, side: false },
  { name: "side_web", count: 30, side: true },
  { name: "side_vision", count: 30, side: true },
];
const SIDE_ALLOWED: Record<string, readonly Rule[]> = {
  side_web: ["web_or_product_search", "citation", "time_sensitive_wording"],
  side_vision: ["image_upload"],
};
const SIDE_REQUIRED: Record<string, readonly Rule[]> = {
  side_web: ["web_or_product_search"],
  side_vision: ["image_upload"],
};

const TIME_SENSITIVE = /\b(today|tonight|tomorrow|yesterday|right now|currently|latest|newest|recent(ly)?|breaking|news|weather|forecast|scores?|standings|stocks?|share price|prices?|exchange rate|this (morning|evening|week|weekend|month|year|season)|next (week|month|year)|as of|up[- ]to[- ]date|trending|release date|opening hours|open now|2025|2026)\b/i;
const MEMORY_WORDING = /\bas you (know|mentioned|said|told me)\b|\bI remember (that )?you\b|\bfrom (our|your) (previous|earlier|past|last) (chat|conversation)s?\b|\bbased on (what I know about you|your memory|your saved)|\bsaved memor|\bmemory (updated|saved)\b/i;
const CITATION_MARKER = /[\ue200-\ue206]|【[^】]*】/;
const CITATION_STRIP = /\ue200[^\ue201]*\ue201|[\ue200-\ue206]|【[^】]*】/g;

// ---------------------------------------------------------------- export shapes

interface Msg {
  author?: { role?: string; name?: string | null };
  create_time?: number | null;
  content?: { content_type?: string; parts?: unknown[]; text?: string };
  metadata?: Record<string, unknown>;
  recipient?: string;
}
interface Node { id?: string; parent?: string | null; message?: Msg | null }
interface Conv {
  id?: string;
  conversation_id?: string;
  mapping?: Record<string, Node>;
  current_node?: string;
  default_model_slug?: string | null;
  memory_scope?: string | null;
  conversation_template_id?: string | null;
  gizmo_id?: string | null;
  create_time?: number | null;
}

export interface ContextMsg { role: "user" | "assistant"; text: string }
export interface TurnRecord {
  id: string;
  conversationId: string;
  position: number;
  context: ContextMsg[];
  target: string;
  answer: string;
  model: string;
  createTime: number | null;
  year: number | null;
  reasons: Rule[];
  /** The user message's uploaded picture pointers (file-service ids), for the vision side stratum. */
  imageFiles: string[];
}

// ---------------------------------------------------------------- active path

/** The conversation's active path, oldest first. `truncated` is true when a parent is missing. */
export function activePath(conv: Conv): { nodes: Node[]; truncated: boolean } {
  const mapping = conv.mapping ?? {};
  const nodes: Node[] = [];
  const seen = new Set<string>();
  let truncated = false;
  let at: string | null | undefined = conv.current_node;
  while (at) {
    if (seen.has(at)) break;
    seen.add(at);
    const node: Node | undefined = mapping[at];
    if (!node) { truncated = true; break; }
    nodes.push(node);
    at = node.parent;
  }
  return { nodes: nodes.reverse(), truncated };
}

// ---------------------------------------------------------------- message helpers

const role = (m: Msg): string => m.author?.role ?? "";
const ctype = (m: Msg): string => m.content?.content_type ?? "";
const metaOf = (m: Msg): Record<string, unknown> => m.metadata ?? {};
const nonEmptyArray = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

export function stripCitations(text: string): string {
  return text.replace(CITATION_STRIP, "").replace(/[ \t]+\n/g, "\n").trim();
}

function rawText(m: Msg): string {
  const type = ctype(m);
  if (type !== "text" && type !== "multimodal_text") return "";
  const parts = m.content?.parts ?? [];
  return parts.filter((p): p is string => typeof p === "string").join("\n");
}
const textOf = (m: Msg): string => stripCitations(rawText(m));

function hasPart(m: Msg, test: (part: Record<string, unknown>) => boolean): boolean {
  for (const p of m.content?.parts ?? []) {
    if (p && typeof p === "object" && test(p as Record<string, unknown>)) return true;
  }
  return false;
}
const partType = (p: Record<string, unknown>): string => String(p.content_type ?? "");
const hasImagePart = (m: Msg): boolean => hasPart(m, (p) => partType(p).includes("image"));
/** The ids of the pictures a message uploaded (`file-service://file-ABC` becomes `file-ABC`). */
function imagePointers(m: Msg): string[] {
  const out: string[] = [];
  for (const p of m.content?.parts ?? []) {
    if (p && typeof p === "object" && partType(p as Record<string, unknown>) === "image_asset_pointer") {
      const ptr = String((p as Record<string, unknown>).asset_pointer ?? "").replace(/^file-service:\/\//, "");
      if (ptr) out.push(ptr);
    }
  }
  return out;
}
const toolName = (m: Msg): string => `${m.author?.name ?? ""} ${m.recipient ?? ""}`.toLowerCase();

const isHidden = (m: Msg): boolean =>
  role(m) === "system" || metaOf(m).is_visually_hidden_from_conversation === true || ctype(m) === "user_editable_context";

function usesWeb(m: Msg): boolean {
  const meta = metaOf(m);
  if (/\b(web|web\.run|browser|search|bing)\b|web\./.test(toolName(m))) return true;
  if (["tether_browsing_display", "tether_quote", "system_error_search"].includes(ctype(m))) return true;
  if (nonEmptyArray(meta.search_queries) || nonEmptyArray(meta.search_result_groups) || nonEmptyArray(meta.product_entities)) return true;
  if (meta.search_source !== undefined || meta.is_search_enabled === true) return true;
  const refs = meta.content_references;
  return Array.isArray(refs) && refs.some((r) => /product|shopping/i.test(String((r as { type?: unknown })?.type ?? "")));
}
function usesCode(m: Msg): boolean {
  return /python|container\.exec|code_interpreter/.test(toolName(m)) || ["code", "execution_output"].includes(ctype(m)) || metaOf(m).aggregate_result !== undefined;
}
function usesImageGen(m: Msg): boolean {
  if (/dalle|text2im|image_gen|imagegen/.test(toolName(m))) return true;
  if (metaOf(m).image_gen_title !== undefined) return true;
  return role(m) !== "user" && hasImagePart(m);
}
function isVoice(m: Msg): boolean {
  const type = ctype(m);
  if (type.includes("audio") || type === "real_time_user_audio_video_asset_pointer") return true;
  if (metaOf(m).voice_mode_message === true) return true;
  return hasPart(m, (p) => /audio/.test(partType(p)));
}
function isWidget(m: Msg): boolean {
  if (/canmore|widget|weather|sports|finance|stocks|nav_list|api_tool/.test(toolName(m))) return true;
  const meta = metaOf(m);
  if (meta.widget !== undefined || meta.sports_data !== undefined || meta.weather !== undefined) return true;
  const refs = meta.content_references;
  return Array.isArray(refs) && refs.some((r) => /weather|sports|finance|map|widget/i.test(String((r as { type?: unknown })?.type ?? "")));
}
const hasAttachment = (m: Msg): boolean => nonEmptyArray(metaOf(m).attachments);
/** CALIBRATE-01 (2026-12-02, counted on the real export): 1,478 user messages carry attachments, 1,278 of them are the image uploads the image rule already counts; the other 200 plus the 290 file references are the design note's 283 file turns. */
const hasFileAttachment = (m: Msg): boolean => nonEmptyArray(metaOf(m).attachments) && !hasImagePart(m);
const refTypes = (m: Msg): string[] => (Array.isArray(metaOf(m).content_references) ? (metaOf(m).content_references as unknown[]) : []).map((r) => String((r as { type?: unknown })?.type ?? ""));
const hasFileRef = (m: Msg): boolean => role(m) === "assistant" && refTypes(m).includes("file");
/** An answer that carries pictures is not a plain-text answer; entity cards and hidden markers are not a reason to drop a turn. */
const hasImageGroupRef = (m: Msg): boolean => refTypes(m).includes("image_group");
const hasCitation = (m: Msg): boolean => {
  const meta = metaOf(m);
  return nonEmptyArray(meta.citations) || nonEmptyArray(meta.content_references) || CITATION_MARKER.test(rawText(m));
};

function latinShare(text: string): { letters: number; share: number } {
  let letters = 0;
  let latin = 0;
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    letters++;
    if (/[A-Za-z\u00C0-\u024F]/.test(ch)) latin++;
  }
  return { letters, share: letters === 0 ? 1 : latin / letters };
}

// ---------------------------------------------------------------- turns

interface Group { user: Msg; rest: Msg[] }

/** One record per user message on the active path (the assistant turn that answers it).
 *  Dedupe is cross-conversation, so `duplicate` is added later by `markDuplicates`. */
export function buildTurns(conv: Conv, fallbackId = "conv"): TurnRecord[] {
  const convId = conv.id ?? conv.conversation_id ?? fallbackId;
  const { nodes, truncated } = activePath(conv);
  const groups: Group[] = [];
  for (const node of nodes) {
    const m = node.message;
    if (!m || isHidden(m)) continue;
    if (role(m) === "user") groups.push({ user: m, rest: [] });
    else if (groups.length > 0) groups[groups.length - 1]!.rest.push(m);
  }

  const template = String(conv.conversation_template_id ?? conv.gizmo_id ?? "");
  const projectChat = /^g-p-/.test(template) || /project/i.test(String(conv.memory_scope ?? ""));
  const customGpt = /^g-(?!p-)/.test(template);

  const turns: TurnRecord[] = [];
  const context: ContextMsg[] = [];
  let contextChars = 0;
  // CALIBRATE-01: an earlier picture, file, audio, file citation, memory or empty user message makes the next LACK_WINDOW turns unfair (counted on the real export: 2,788 turns at 3, the design note's 2,701; sticky for the whole conversation it was 5,953). A truncated path lacks context for every turn.
  const LACK_WINDOW = 3;
  let lackAt = truncated ? -Infinity : Number.NEGATIVE_INFINITY;
  let lackAlways = truncated;

  groups.forEach((group, position) => {
    const reasons = new Set<Rule>();
    const target = textOf(group.user);
    const answerMsgs = group.rest.filter((m) => role(m) === "assistant" && (m.recipient ?? "all") === "all" && textOf(m) !== "");
    const answerMsg = answerMsgs[answerMsgs.length - 1];
    const answer = answerMsg ? textOf(answerMsg) : "";
    const all = [group.user, ...group.rest];

    if (projectChat) reasons.add("project_chat");
    if (customGpt) reasons.add("custom_gpt");
    if (group.rest.some(usesWeb)) reasons.add("web_or_product_search");
    if (lackAlways || (position - lackAt <= LACK_WINDOW && position > lackAt)) reasons.add("earlier_context_missing");
    if (contextChars > MAX_CONTEXT_CHARS) reasons.add("prior_context_over_96k");
    if (hasImagePart(group.user)) reasons.add("image_upload");
    if (answer.length < MIN_ANSWER_CHARS) reasons.add("no_answer_or_short");
    if (TIME_SENSITIVE.test(target)) reasons.add("time_sensitive_wording");
    if (all.some(isVoice)) reasons.add("voice");
    if (all.some(usesCode)) reasons.add("code_interpreter");
    if (hasFileAttachment(group.user) || group.rest.some(hasFileRef)) reasons.add("file_attachment");
    if (group.rest.some((m) => role(m) === "assistant" && hasImageGroupRef(m))) reasons.add("citation");
    if (MEMORY_WORDING.test(answer) || group.rest.some((m) => /\bbio\b/.test(toolName(m)))) reasons.add("memory_cited");
    if (group.rest.some(usesImageGen)) reasons.add("image_generation");
    if (group.rest.some(isWidget)) reasons.add("widget_answer");
    if (position === 0 && target.length < TINY_FIRST_TURN_CHARS) reasons.add("tiny_first_turn");
    if (target.length > HUGE_PASTE_CHARS) reasons.add("huge_paste");
    const latin = latinShare(target);
    if (latin.letters >= NON_LATIN_MIN_LETTERS && latin.share < NON_LATIN_MAX_SHARE) reasons.add("non_latin");

    const slug = String(answerMsg ? metaOf(answerMsg).model_slug ?? conv.default_model_slug ?? "" : conv.default_model_slug ?? "").toLowerCase();
    if (/^gpt-3\.5|^text-davinci|4o-mini/.test(slug)) reasons.add("excluded_model");

    const time = answerMsg?.create_time ?? group.rest.find((m) => typeof m.create_time === "number")?.create_time ?? conv.create_time ?? null;
    if (time === null || time < ERA_START_SECONDS) reasons.add("before_reference_era");

    turns.push({
      id: `${convId}:${position}`,
      conversationId: convId,
      position,
      context: context.slice(),
      target,
      answer,
      model: slug,
      createTime: time,
      year: time === null ? null : new Date(time * 1000).getUTCFullYear(),
      reasons: RULES.filter((r) => reasons.has(r)),
      imageFiles: imagePointers(group.user),
    });

    // Fold this turn into the context for the next one.
    if (target === "") lackAt = position;
    // An earlier turn with no answer text (thinking only or a stopped reply) is not lost context on its own: counted on the real export it alone put 3,500 later turns in this rule, against the design note's 2,701 that need an attachment, audio, memory or file citation.
    if (all.some(isVoice) || group.rest.some(hasFileRef) || MEMORY_WORDING.test(answer)) lackAt = position;
    if (all.some(hasAttachment)) lackAt = position;
    if (hasImagePart(group.user)) lackAt = position; // an earlier picture is context the replay lacks
    if (target !== "") { context.push({ role: "user", text: target }); contextChars += target.length; }
    if (answer !== "") { context.push({ role: "assistant", text: answer }); contextChars += answer.length; }
  });
  return turns;
}

// ---------------------------------------------------------------- stratum

const RE_CODE = /```|\b(function|class|stack ?trace|exception|compile|python|javascript|typescript|sql|regex|bash|docker|api|bug|error code|script|json|html|css|git)\b/i;
const RE_MATH = /\b(solve|calculate|equation|integral|derivative|probability|prove|theorem|algebra|geometry|how many|percent(age)?)\b|\d\s*[-+*/^=]\s*\d/i;
const RE_WRITING = /\b(rewrite|proofread|edit this|draft|write (me )?an? (email|letter|message|cover letter|essay)|summari[sz]e|paraphrase|rephrase|improve this|tone)\b/i;
const RE_SENSITIVE = /\b(symptoms?|diagnos\w*|medication|dosage|doctor|lawyer|legal|lawsuit|contract|tax(es)?|invest\w*|loan|mortgage|debt|therapy|anxiety|depress\w*)\b/i;
const RE_CREATIVE = /\b(story|poem|song|lyrics|haiku|character|fiction|plot|rhyme|joke|name ideas?|brainstorm)\b/i;
const RE_HOWTO = /\b(how (do|can|to|should)|explain|why (is|are|do|does)|what is the difference|tips|steps|guide|recommend\w*)\b/i;

export function classify(turn: TurnRecord): string {
  const t = turn.target;
  if (t.length > 1500) return "long_context";
  if (RE_CODE.test(t)) return "code_tech";
  if (RE_MATH.test(t)) return "math_reasoning";
  if (RE_WRITING.test(t)) return "writing_edit";
  if (RE_SENSITIVE.test(t)) return "sensitive_advice";
  if (RE_CREATIVE.test(t)) return "creative";
  if (RE_HOWTO.test(t)) return "how_to_explain";
  if (t.length <= 160) return "quick_question";
  return "general";
}

type PositionBucket = "first" | "mid" | "late";
const bucketOf = (position: number): PositionBucket => (position === 0 ? "first" : position <= 2 ? "mid" : "late");

// ---------------------------------------------------------------- pass 1 and sampling

interface Meta {
  id: string;
  conversationId: string;
  position: number;
  year: number | null;
  reasons: Rule[];
  key: string;
  main: string;
  batch: number;
  imageFiles: string[];
}

const normalizeKey = (text: string): string =>
  createHash("sha1").update(text.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");

/** Seeded PRNG (mulberry32) so the same seed and export give the same sample. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface Candidate { id: string; conversationId: string; position: number; stratum: string; side: boolean }
export interface Stats {
  seed: number;
  conversations: number;
  turns: number;
  kept: number;
  sampled: number;
  perRule: Record<string, number>;
  perYearAll: Record<string, number>;
  perYearKept: Record<string, number>;
  perStratum: Record<string, { side: boolean; target: number; pool: number; sampled: number; short: number }>;
}
export interface SampledTurn extends TurnRecord { stratum: string; side: boolean }
export interface ExtractResult { stats: Stats; candidates: Candidate[]; turns: SampledTurn[] }

const yearKey = (y: number | null): string => (y === null ? "unknown" : String(y));
const bump = (o: Record<string, number>, k: string): void => { o[k] = (o[k] ?? 0) + 1; };

function drawStratum(def: StratumDef, pool: Meta[], used: Set<string>, rand: () => number): Meta[] {
  const shuffledPool = shuffled(pool, rand);
  const picked: Meta[] = [];
  const take = (meta: Meta): boolean => {
    if (used.has(meta.conversationId)) return false;
    used.add(meta.conversationId);
    picked.push(meta);
    return true;
  };
  const n2026 = Math.round(def.count * SHARE_2026);
  const yearQuota: [string, number][] = [["2026", n2026], ["other", def.count - n2026]];
  for (const [yearGroup, quota] of yearQuota) {
    const first = Math.round(quota * POSITION_MIX.first);
    const mid = Math.round(quota * POSITION_MIX.mid);
    const cells: [PositionBucket, number][] = [["first", first], ["mid", mid], ["late", quota - first - mid]];
    for (const [bucket, cellQuota] of cells) {
      let got = 0;
      for (const meta of shuffledPool) {
        if (got >= cellQuota) break;
        const inYear = (meta.year === 2026) === (yearGroup === "2026");
        if (!inYear || bucketOf(meta.position) !== bucket) continue;
        if (take(meta)) got++;
      }
    }
  }
  for (const meta of shuffledPool) {
    if (picked.length >= def.count) break;
    if (!picked.includes(meta)) take(meta);
  }
  return picked;
}

/** Runs both passes. `readBatches` yields one array of conversations per export file and is called
 *  twice (pass 1 reads every turn's flags, pass 2 rebuilds the full text of the sampled turns). */
export function extract(readBatches: () => Iterable<unknown[]>, opts: { seed?: number; hasImageFile?: (pointer: string) => boolean } = {}): ExtractResult {
  const seed = opts.seed ?? DEFAULT_SEED;
  const metas: Meta[] = [];
  let conversations = 0;
  let batchIndex = 0;
  for (const batch of readBatches()) {
    batch.forEach((raw, i) => {
      const conv = raw as Conv;
      conversations++;
      for (const turn of buildTurns(conv, `b${batchIndex}-c${i}`)) {
        metas.push({
          id: turn.id, conversationId: turn.conversationId, position: turn.position, year: turn.year,
          reasons: turn.reasons, key: normalizeKey(turn.target), main: classify(turn), batch: batchIndex, imageFiles: turn.imageFiles,
        });
      }
    });
    batchIndex++;
  }

  // Order is fixed by id so the result does not depend on file order.
  metas.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  // Exact duplicate prompts: keep one, preferring a turn that has no other drop reason.
  const groups = new Map<string, Meta[]>();
  for (const m of metas) {
    if (m.key === normalizeKey("")) continue;
    const g = groups.get(m.key);
    if (g) g.push(m); else groups.set(m.key, [m]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const keeper = g.find((m) => m.reasons.length === 0) ?? g[0]!;
    for (const m of g) if (m !== keeper) m.reasons = RULES.filter((r) => r === "duplicate" || m.reasons.includes(r));
  }

  const stats: Stats = {
    seed, conversations, turns: metas.length, kept: 0, sampled: 0,
    perRule: Object.fromEntries(RULES.map((r) => [r, 0])),
    perYearAll: {}, perYearKept: {}, perStratum: {},
  };
  for (const m of metas) {
    bump(stats.perYearAll, yearKey(m.year));
    for (const r of m.reasons) stats.perRule[r] = (stats.perRule[r] ?? 0) + 1;
    if (m.reasons.length === 0) { stats.kept++; bump(stats.perYearKept, yearKey(m.year)); }
  }

  // Pools per stratum.
  const pools = new Map<string, Meta[]>(STRATA.map((s) => [s.name, []]));
  for (const m of metas) {
    if (m.reasons.length === 0) pools.get(m.main)?.push(m);
    for (const [side, allowed] of Object.entries(SIDE_ALLOWED)) {
      const required = SIDE_REQUIRED[side]!;
      if (side === "side_vision" && opts.hasImageFile && !(m.imageFiles.length > 0 && m.imageFiles.every((f) => opts.hasImageFile!(f)))) continue; // the vision test needs the picture on disk
      if (required.every((r) => m.reasons.includes(r)) && m.reasons.every((r) => allowed.includes(r))) pools.get(side)?.push(m);
    }
  }

  // Main strata first, scarcest first; then side strata. One prompt per conversation overall.
  const rand = seededRandom(seed);
  const used = new Set<string>();
  const order = [...STRATA].sort((a, b) =>
    Number(a.side) - Number(b.side) || pools.get(a.name)!.length - pools.get(b.name)!.length || (a.name < b.name ? -1 : 1));
  const sampledMeta = new Map<string, { meta: Meta; def: StratumDef }>();
  const ordered: { meta: Meta; def: StratumDef }[] = [];
  for (const def of order) {
    const pool = pools.get(def.name)!;
    const picked = drawStratum(def, pool, used, rand);
    stats.perStratum[def.name] = { side: def.side, target: def.count, pool: pool.length, sampled: picked.length, short: def.count - picked.length };
    for (const meta of picked) {
      const entry = { meta, def };
      sampledMeta.set(meta.id, entry);
      ordered.push(entry);
    }
  }
  stats.sampled = ordered.length;

  const candidates: Candidate[] = ordered.map(({ meta, def }) => ({
    id: meta.id, conversationId: meta.conversationId, position: meta.position, stratum: def.name, side: def.side,
  }));

  // Pass 2: rebuild the full text for the sampled turns only.
  const wantedBatches = new Set(ordered.map((e) => e.meta.batch));
  const full = new Map<string, TurnRecord>();
  batchIndex = 0;
  for (const batch of readBatches()) {
    if (wantedBatches.has(batchIndex)) {
      batch.forEach((raw, i) => {
        for (const turn of buildTurns(raw as Conv, `b${batchIndex}-c${i}`)) if (sampledMeta.has(turn.id)) full.set(turn.id, turn);
      });
    }
    batchIndex++;
  }
  const turns: SampledTurn[] = [];
  for (const { meta, def } of ordered) {
    const turn = full.get(meta.id);
    if (turn) turns.push({ ...turn, reasons: meta.reasons, stratum: def.name, side: def.side });
  }
  return { stats, candidates, turns };
}

// ---------------------------------------------------------------- output

export function formatStats(stats: Stats): string {
  const lines: string[] = [];
  lines.push(`seed ${stats.seed}: ${stats.conversations} conversations, ${stats.turns} turns, ${stats.kept} kept, ${stats.sampled} sampled`);
  lines.push("", "drop reasons (a turn counts under every rule it hits)");
  for (const r of RULES) lines.push(`  ${r.padEnd(26)} ${stats.perRule[r] ?? 0}`);
  lines.push("", "strata (side = web or vision side test)");
  for (const [name, s] of Object.entries(stats.perStratum)) {
    lines.push(`  ${(name + (s.side ? " [side]" : "")).padEnd(26)} pool ${s.pool}  target ${s.target}  sampled ${s.sampled}  short ${s.short}`);
  }
  lines.push("", "years (all / kept)");
  for (const y of Object.keys(stats.perYearAll).sort()) lines.push(`  ${y.padEnd(26)} ${stats.perYearAll[y]} / ${stats.perYearKept[y] ?? 0}`);
  return lines.join("\n");
}

export function writeOutputs(result: ExtractResult, outDir: string): void {
  mkdirSync(join(outDir, "corpus"), { recursive: true });
  const candidates = { version: 1, seed: result.stats.seed, candidates: result.candidates };
  writeFileSync(join(outDir, "sample-candidates-v1.json"), JSON.stringify(candidates, null, 2) + "\n");
  writeFileSync(join(outDir, "corpus", "turns.jsonl"), result.turns.map((t) => JSON.stringify(t)).join("\n") + (result.turns.length ? "\n" : ""));
  writeFileSync(join(outDir, "stats.json"), JSON.stringify(result.stats, null, 2) + "\n");
}

/** Yields the parsed array of each conversations file, one file at a time. */
export function* readExportDir(dir: string): Generator<unknown[]> {
  const files = readdirSync(dir).filter((f) => /^conversations(-\d+)?\.json$/.test(f)).sort();
  if (files.length === 0) throw new Error(`No conversations-NNN.json files in ${dir}. Pass the export folder with --export <dir>.`);
  for (const f of files) {
    const data: unknown = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (!Array.isArray(data)) throw new Error(`${f} is not a JSON array. Pass an unmodified ChatGPT export folder.`);
    yield data;
  }
}

function main(): void {
  const arg = (name: string): string | null => {
    const at = process.argv.indexOf(name);
    return at < 0 ? null : (process.argv[at + 1] ?? null);
  };
  const exportDir = arg("--export");
  if (!exportDir) {
    console.error("Missing --export <dir>. Usage: bun run scripts/bench/chatgptGapExtract.ts --export <dir> [--seed N] [--out <dir>]");
    process.exit(2);
  }
  if (!existsSync(exportDir)) {
    console.error(`Export folder not found: ${exportDir}. Check the path.`);
    process.exit(2);
  }
  const seed = Number(arg("--seed") ?? DEFAULT_SEED);
  if (!Number.isInteger(seed)) {
    console.error("--seed must be an integer.");
    process.exit(2);
  }
  const outDir = resolve(arg("--out") ?? join(import.meta.dir, "..", "..", "..", "data-scratch", "chatgpt-gap"));
  const present = new Set(readdirSync(exportDir));
  const names = [...present];
  const result = extract(() => readExportDir(exportDir), { seed, hasImageFile: (ptr) => present.has(ptr) || names.some((n) => n.startsWith(ptr)) });
  writeOutputs(result, outDir);
  console.log(formatStats(result.stats));
  console.log(`\nwrote ${outDir}`);
}

if (import.meta.main) main();
