import { z } from "zod";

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