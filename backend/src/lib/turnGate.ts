// OPS-13: the checks the written turn route (POST /api/turn) and the streaming turn route (POST /api/turn/stream) both run before a
// turn starts, in one place, so a safety gate fixed here is fixed for both. Same checks, same plain-words text, one order.
import type { PersonRow } from "@/types";
import { personalitySaveSchema, type PersonalitySaveBody } from "@/lib/companionPersonality";
import { robotTurnDropped, SOURCE_NOT_PERSON_CODE, SOURCE_NOT_PERSON_LINE } from "@/lib/peopleGate";
import { isOwnerOrAdmin, canHaveTemporaryChat } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import { automaticTvDirectionDropForTurn, updateRobotTvDirection } from "@/lib/robotTvDirection";
import { personWithinTurnBudget, personWithinEphemeralBudget } from "@/lib/llm";
import { isFixedHomeCardQuery } from "@/lib/homeCardQueries";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { parseTurnExtras, parseSourceDirection, type TurnRequest } from "@/lib/turnRequest";
import type { Surface } from "@/lib/turnShared";

export const RATE_LIMIT_RESPONSE = { error: "Too many requests too quickly.", code: "turn_rate_limited" } as const;

/** One refusal a gate step can return, in the words every entry shares. */
export type TurnGateStep = { ok: true } | { ok: false; status: 403 | 429; error: string; code?: string };

/** The per-person turn budget, the one rate limit every entry that begins a turn takes from (written, streaming, API, voice satellite, skill try). */
export function gateTurnBudget(actor: PersonRow): TurnGateStep {
  return personWithinTurnBudget(actor.id) ? { ok: true } : { ok: false, status: 429, ...RATE_LIMIT_RESPONSE };
}

/** TEMP-CHAT-01: a temporary (Incognito) turn is for owner, admin and adult only; asking for it as anyone else is a refusal, never ignored. */
export function gateTemporaryTurn(actor: PersonRow, temporary: boolean): TurnGateStep {
  return temporary && !canHaveTemporaryChat(actor) ? { ok: false, status: 403, error: NOT_AVAILABLE_HERE } : { ok: true };
}

/** The gate for an entry that speaks another wire (OpenAI-shaped API, Wyoming satellite): the budget first, then the temporary rule. */
export function gateExternalTurn(actor: PersonRow, opts: { temporary: boolean }): TurnGateStep {
  const budget = gateTurnBudget(actor);
  return budget.ok ? gateTemporaryTurn(actor, opts.temporary) : budget;
}

export type TurnGateRefusal = { ok: false; status: 204 | 400 | 403 | 422 | 429; error: string; code?: string; reason?: string };
export type TurnGateResult = {
  ok: true;
  request: TurnRequest;
  surface: Surface;
  extras: Extract<ReturnType<typeof parseTurnExtras>, { ok: true }>["value"];
  tryDraft: PersonalitySaveBody | undefined;
  /** Streaming only: a Home card's own fixed question, honored when the text matches it exactly. */
  ephemeral: boolean;
} | TurnGateRefusal;

function parseTryDraft(raw: unknown): { ok: true; value: PersonalitySaveBody | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  const parsed = personalitySaveSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

/**
 * `route` says which handler is asking and `deviceId` is the robot or device session's own id, if any.
 * Refusal status 204 means "drop it silently" (an automatic TV-direction calibration or drop); 422 with `code` source_not_person is the
 * people gate (the streaming route turns it into its own error line, which the robot host reads as a cancel).
 */
export async function gateTurnRequest(actor: PersonRow, request: TurnRequest, surface: { route: "turn" | "stream"; deviceId?: string }): Promise<TurnGateResult> {
  const stream = surface.route === "stream";
  const deviceId = surface.deviceId;
  const parsedExtras = parseTurnExtras(request);
  if (!parsedExtras.ok) return { ok: false, status: 400, error: "Invalid turn request", code: "invalid_input" };
  const tryDraft = parseTryDraft(request.try_draft);
  if (!tryDraft.ok) return { ok: false, status: 400, error: "That draft could not be read. Check the personality choices and try again.", code: "invalid_input" };
  const turnSurface = (request.surface ?? "chat") as Surface;
  const sourceDirection = parseSourceDirection(request);
  if (turnSurface === "robot" && deviceId && (request.text ?? "")) {
    const decision = await automaticTvDirectionDropForTurn({ sourceEvidence: request.source_evidence, deviceId, sourceDirectionRad: sourceDirection, text: request.text ?? "", speakerEvidence: request.speaker_evidence, actor, robotTalking: request.robot_speaking === true, conversationId: request.conversation_id });
    if (decision.calibration) {
      if (sourceDirection !== undefined) updateRobotTvDirection(actor, deviceId, sourceDirection, decision.calibration);
      return { ok: false, status: 204, error: "" };
    }
    if (decision.drop) {
      console.info("[robot-tv] dropped=1");
      return { ok: false, status: 204, error: "" };
    }
  }
  // HP1 (people gate v0): both routes drop the same turns (a robot session may reach both).
  const dropped = robotTurnDropped(deviceId, request.source_evidence);
  if (dropped) return { ok: false, status: 422, error: SOURCE_NOT_PERSON_LINE, code: SOURCE_NOT_PERSON_CODE, reason: dropped.reason };
  // getmaipai/home#91: `ephemeral` is honored only for a Home card's own fixed question, and only on the streaming route.
  let ephemeral = false;
  if (stream) {
    ephemeral = request.ephemeral === true && isFixedHomeCardQuery(request.text ?? "");
    if (request.ephemeral === true && !ephemeral) console.warn(`[turn/stream] ephemeral requested for a non-widget utterance from ${actor.id}; logging it normally`);
  }
  // getmaipai/home#102: the budget is read after the body, since the card's own question pays from its own bucket.
  if (ephemeral ? !personWithinEphemeralBudget(actor.id) : !gateTurnBudget(actor).ok) return { ok: false, status: 429, ...RATE_LIMIT_RESPONSE };
  // ADMIN-COMPARE-01 (b): bare mode is owner/admin only and never for a minor. Checked on both routes so neither can be reached with it.
  if (request.bare === true) {
    if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "bare mode is owner/admin only" };
    if (speakerAgeBand(actor, new Date()) !== "adult") return { ok: false, status: 403, error: "bare mode is not available to a minor" };
  }
  // TEMP-CHAT-01: the clean 403 (resolveOrCreateConversation() asserts the same thing again as the structural backstop).
  const temporaryGate = gateTemporaryTurn(actor, request.temporary === true);
  if (!temporaryGate.ok) return temporaryGate;
  return { ok: true, request, surface: turnSurface, extras: parsedExtras.value, tryDraft: tryDraft.value, ephemeral };
}
