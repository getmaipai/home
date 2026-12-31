import { z } from "zod";
import type { ChatAudioPart } from "@/wire";
import { REPLY_LANGUAGES } from "@/lib/replyLanguages";

export const evidenceSchema = z.object({ person: z.string().regex(/^person-[a-z0-9]{6,}$/).nullable(), basis: z.enum(["signed_in", "voice", "face", "voice_and_face", "claimed", "unknown"]), level: z.enum(["confirmed", "tentative", "unknown"]) }).strict();
export const presentSchema = z.array(evidenceSchema).nullable();
// APPROVE-CARD-01: a tapped approve/deny card on a parked confirm.
export const askAnswerSchema = z.union([z.object({ turn_id: z.string(), approved: z.boolean(), edit: z.record(z.string(), z.union([z.string(), z.number()])).optional() }).strict(), z.object({ turn_id: z.string(), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) }).strict(), z.object({ offer_id: z.string().min(1).max(128), approved: z.boolean() }).strict()]);

/** The shared extras every turn request may carry: who is speaking, who else is in the room, and an answered ask card. */
export function parseTurnExtras(body: unknown): { ok: true; value: { speaker_evidence?: z.infer<typeof evidenceSchema> | null; present?: z.infer<typeof presentSchema>; ask_answer?: z.infer<typeof askAnswerSchema> } } | { ok: false } {
  const parsed = z.object({ speaker_evidence: evidenceSchema.nullish(), present: presentSchema.optional(), ask_answer: askAnswerSchema.optional() }).safeParse(body);
  if (!parsed.success) return { ok: false };
  return { ok: true, value: parsed.data };
}

/** A source direction in radians within one full turn, or undefined when the caller sent nothing usable. */
export function parseSourceDirection(body: { source_direction_rad?: unknown }): number | undefined {
  return typeof body.source_direction_rad === "number" && Number.isFinite(body.source_direction_rad) && body.source_direction_rad >= 0 && body.source_direction_rad <= 2 * Math.PI ? body.source_direction_rad : undefined;
}

const INVALID_TURN_REQUEST = { error: "Invalid turn request", code: "invalid_input" } as const;
const str = z.string().optional();
const bool = z.boolean().optional();
/** Fields a handler or a deeper gate validates itself with its own plain-words message: declared here once, passed through as sent. */
const loose = <T>() => z.custom<T>(() => true).optional();

/**
 * OPS-13: the one turn request body, read by the written route (POST /api/turn) and the streaming route (POST /api/turn/stream).
 * Every field either handler reads is declared here once. Unknown fields are dropped; a field of the wrong type is a plain 400.
 * A null on a plain text or yes/no field reads as left out. A field only the streaming route acts on is declared too, so the
 * two routes share one shape; the written route ignores it as it always did.
 */
export const turnRequestSchema = z.object({
  surface: str, text: str, model: str, thinking: bool,
  /** PREP-52: the picked thinking level of this message; left out is Standard. */
  level: z.enum(["boost", "max"]).optional(),
  conversation_id: str, mention_companion_id: str, try_companion_id: str,
  /** The saved skill the person picked by name for this message. */
  skill_id: str,
  supersedes: str, continuation_of: str, continuation_text: str,
  turn_id: str, resume_token: str,
  /** HOME-12 translation mode: the language the reply is written in, from the closed list (lib/replyLanguages.ts). */
  reply_language: z.enum(REPLY_LANGUAGES).optional(),
  /** PREP-42: the composer's local-coder pick (level and permission) for a coding session this turn asks to start. Full access is not a value here. */
  code_pick: z.object({ tier: z.enum(["standard", "boost", "max"]).optional(), mode: z.enum(["plan", "ask", "auto_edit"]) }).strict().optional(),
  ephemeral: bool, bare: bool, temporary: bool, spoken: bool, robot_speaking: bool,
  /** STT-SMARTTURN-01 */
  speculative: bool, interrupting: bool, confirm: bool,
  // Checked by parseTurnExtras, parseTryDraft, parseSourceDirection, castMentionIds, parseCurrentLocation and the attachment checks.
  mentions: loose<unknown>(), try_draft: loose<unknown>(), speaker_evidence: loose<unknown>(), present: loose<unknown>(), ask_answer: loose<unknown>(),
  page_context: loose<unknown>(), composer: loose<unknown>(), current_location: loose<unknown>(), source_evidence: loose<unknown>(),
  source_direction_rad: loose<number>(), resume_from: loose<number>(), stt_ms: loose<number>(),
  document_attachments: loose<{ name: string; media_type: string; data: string }[]>(),
  images: loose<{ id: string; name: string; width: number; height: number; media_type: string }[]>(),
  audio: loose<ChatAudioPart[]>(),
});
export type TurnRequest = z.infer<typeof turnRequestSchema>;

const PLAIN_KEYS = ["surface", "text", "model", "thinking", "level", "conversation_id", "mention_companion_id", "try_companion_id", "skill_id", "supersedes", "continuation_of", "continuation_text", "turn_id", "resume_token", "reply_language", "ephemeral", "bare", "temporary", "spoken", "robot_speaking", "speculative", "interrupting", "confirm"] as const;

export function parseTurnRequest(raw: unknown): { ok: true; request: TurnRequest } | { ok: false; status: 400; error: string; code: string } {
  const record: Record<string, unknown> = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  for (const key of PLAIN_KEYS) if (record[key] === null) delete record[key];
  const parsed = turnRequestSchema.safeParse(record);
  if (!parsed.success) return { ok: false, status: 400, ...INVALID_TURN_REQUEST };
  return { ok: true, request: parsed.data };
}

/** The one place either turn route reads its body: unreadable JSON is an empty request, as it always was. */
export async function readTurnRequest(c: { req: { json(): Promise<unknown> } }): Promise<ReturnType<typeof parseTurnRequest>> {
  return parseTurnRequest(await c.req.json().catch(() => ({})));
}
