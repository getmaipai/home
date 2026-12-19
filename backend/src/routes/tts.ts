import { createRoute, z } from "@hono/zod-openapi";
import { requireAuth } from "@/middleware/auth";
import { synthesizeSpeech } from "@/lib/tts";
import { getHouseholdSettingValue } from "@/lib/settings";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { speakerAgeBand } from "@/lib/ageBand";
import { getTtsTags } from "@/lib/ttsCapabilities";
import { quietHours } from "@/lib/notifications";
import { speechStyleForCompanion } from "@/lib/companionSpeechStyle";
import { DEFAULT_HESITATION_LEVEL, HESITATION_LEVELS, hasWhisperTag, isProtectedSentence, planForPerson, sentenceIndexFor, type HesitationLevel } from "@/lib/voiceCues";
import type { AppEnv } from "@/types";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { isOwnedStaleTurnGeneration, turnAllowsVoiceCues, turnCompanionId, turnConversationId, turnUtterance, voiceForActiveChat, voiceForTurn } from "@/routes/turn";
import { chooseDelivery } from "@/lib/deliveryChoice";
import { abortConversationPrewarm } from "@/lib/prefixPrewarm";
import { isWhisperMode, isWhisperTurn, noteWhisperTag } from "@/lib/whisperTurns";

export const ttsRoutes = apiRouter();

const TTS_BODY = z.object({
  text: z.string().max(4_000),
  voice: z.string().max(500).optional(),
  turn_id: z.string().optional(),
  generation: z.number().int().optional(),
});

// TTS errors carry a machine-readable `code` alongside the human message -
// the same shape lib/tts.ts's TtsOpResult uses.
const TTS_ERROR = z.object({
  error: z.string(),
  code: z.string(),
});

const ttsSynthesizeRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Voice"],
  summary: "Synthesize speech",
  description:
    "Returns the signed-in person's text as an audio/wav stream using their own tts.voice_id setting, or the robot's selected voice for a robot device session. " +
    "Pipes the TTS backend's response stream straight through without buffering.",
  middleware: [requireAuth] as const,
  request: {
    body: { content: { "application/json": { schema: TTS_BODY } } },
  },
  responses: {
    200: {
      content: { "audio/wav": { schema: z.string().openapi({ format: "binary" }) } },
      description: "The synthesized audio stream.",
    },
    400: {
      content: { "application/json": { schema: TTS_ERROR } },
      description: "Invalid input (empty or too-long text).",
    },
    401: {
      content: { "application/json": { schema: TTS_ERROR } },
      description: "Not signed in.",
    },
    409: { content: { "application/json": { schema: TTS_ERROR } }, description: "The reply was stopped." },
  },
});

const ttsVoiceRoute = createRoute({
  method: "get",
  path: "/voice",
  tags: ["Voice"],
  summary: "Read the voice the current chat speaks in",
  description: "The voice id spoken replies and fillers use right now: the voice of the synth or companion in the person's chat, else their own voice (a robot session: the robot's chain).",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ voice: z.string() }) } }, description: "The voice id." },
    401: { content: { "application/json": { schema: TTS_ERROR } }, description: "Not signed in." },
  },
});
ttsRoutes.openapi(ttsVoiceRoute, (c) => {
  const actor = c.get("person"), deviceId = c.get("deviceId");
  return c.json({ voice: (deviceId ? undefined : voiceForActiveChat(actor)) ?? voiceForSpeech({ actor, deviceId }) }, 200);
});

ttsRoutes.openapi(ttsSynthesizeRoute, async (c) => {
  const handlerStarted = performance.now();
  const actor = c.get("person");
  const body = c.req.valid("json");
  if (body.turn_id) abortConversationPrewarm(actor.id);
  if (body.turn_id && body.generation !== undefined && isOwnedStaleTurnGeneration(body.turn_id, actor.id, body.generation)) return c.json({ error: "That reply was stopped, so this sentence was not spoken. Ask again to hear a new answer.", code: "turn_cancelled" }, 409);
  const voiceId = body.voice ?? (body.turn_id ? voiceForTurn(body.turn_id, actor.id) : undefined) ?? (c.get("deviceId") ? undefined : voiceForActiveChat(actor)) ?? voiceForSpeech({ actor, deviceId: c.get("deviceId") });
  const prepStarted = handlerStarted;
  // REG-02: the composer adds a spoken cue to a model-worded spoken turn's sentence, never to the written text.
  let spoken = body.text;
  // WHISPER-01: the model marked this reply as whispered. Only where voice cues are allowed (never a child or a teen), and no laugh or sigh is added to a whisper.
  // The tag comes with the first sentence, which can be spoken before the turn machine has finished the reply, so it is noted here too.
  if (body.turn_id && hasWhisperTag(body.text)) noteWhisperTag("whisper", body.turn_id, actor.id, turnConversationId(body.turn_id, actor.id));
  const whisper = Boolean(body.turn_id && (isWhisperTurn(body.turn_id) || isWhisperMode(actor.id, turnConversationId(body.turn_id, actor.id))) && turnAllowsVoiceCues(body.turn_id, actor.id));
  if (body.turn_id && !whisper) {
    const configured = getHouseholdSettingValue("voice.hesitations");
    const level = HESITATION_LEVELS.includes(configured as HesitationLevel) ? (configured as HesitationLevel) : DEFAULT_HESITATION_LEVEL;
    if (level !== "off") {
      const band = speakerAgeBand(actor, new Date()), supportedTags = await getTtsTags(), blocked = !turnAllowsVoiceCues(body.turn_id, actor.id);
      // VOICE-DELIVERY-01: from a turn's second sentence on, the small model chooses the delivery (never the first: it would delay the first sound).
      // SPEECH-STYLE-02: the companion's own style (a rate and its sounds) replaces the small model's choice and the household presets.
      const style = speechStyleForCompanion(turnCompanionId(body.turn_id, actor.id), quietHours(actor, new Date()).active);
      const choice = !style && band === "adult" && !blocked && supportedTags.length > 0 && sentenceIndexFor(actor.id, body.turn_id) >= 1 && !isProtectedSentence(body.text.trim())
        ? await chooseDelivery(body.text, turnUtterance(body.turn_id, actor.id), supportedTags) : undefined;
      spoken = planForPerson(actor.id, { text: body.text, turnId: body.turn_id, level, band, supportedTags, blocked, choice, style }).text;
    }
  }
  const prepMs = Math.max(0, Math.round(performance.now() - prepStarted));
  const result = await synthesizeSpeech(spoken, voiceId, whisper ? { whisper: true } : {});
  if (result.ok && body.turn_id) {
    const turn = await import("@/routes/turn");
    turn.markTurnFirstAudio(body.turn_id, actor.id, Math.round(performance.now() - handlerStarted));
    if (result.value.tts_resolve_ms !== undefined && result.value.tts_stack_ms !== undefined) turn.markTurnTtsSteps(body.turn_id, actor.id, { tts_prep_ms: prepMs, tts_resolve_ms: result.value.tts_resolve_ms, tts_stack_ms: result.value.tts_stack_ms });
    turn.noteSpokenAudioHandedOff(body.turn_id, actor.id, body.text);
  }
  if (!result.ok) {
    return c.json({ error: result.error, code: result.code }, result.status);
  }
  const resolveMs = result.value.tts_resolve_ms ?? 0, stackMs = result.value.tts_stack_ms ?? 0;
  const stepsHeader = `prep=${prepMs},resolve=${resolveMs},stack=${stackMs}`;
  return new Response(result.value.stream, { headers: { "content-type": result.value.contentType, "x-maipai-tts-ttfa-ms": String(Math.max(0, Math.round(performance.now() - handlerStarted))), "x-maipai-tts-steps-ms": stepsHeader } });
});
