// STT routes (session-c-brain-and-voice.md step 5): push-to-talk's
// server half. Any signed-in person, no role gate - the same posture
// /api/llm/chat and /api/tts already take: transcribing your own voice
// isn't a privileged action.
import { robotMuted } from "@/lib/robotQuiet";
import { openSpokenApproval } from "@/lib/codingSpokenApproval";
import { robotHearsTone } from "@/lib/robotDefaults";
import { createRoute, z } from "@hono/zod-openapi";
import { upgradeWebSocket } from "hono/bun";
import { requireAuth } from "@/middleware/auth";
import { SttSession, decodeWav, getEndpointer } from "@/lib/sttSession";
import { transcribeUtterance } from "@/lib/stt";
import { voiceFailureLine } from "@/lib/failureCopy";
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";
import type { SttStatusResponse, SttTranscribeResponse } from "@maipai/spec/voice/ts/sttTypes.js";
import type { AppEnv } from "@/types";
import { robotsEnabled } from "@/lib/robots";
import { getDeviceById } from "@/lib/devices";
import { registerDuplexSocket } from "@/lib/duplexUsage";
import { getCookie } from "hono/cookie";
import { resolveSessionDeviceId } from "@/middleware/auth";
import { getPersonSettingValue, getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { countLiveVoicePrintsForPerson } from "@/lib/biometricPrints";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { attachSpeechTiming, findVoiceTiming, setCuePlaybackTiming, setFirstSentenceBeforeFinal, setVoiceOutcome, setVoiceTiming, VoiceTimingMessageSchema } from "@/lib/voiceTiming";
import { scoreEdgePartial } from "@/lib/turnEnd";
import { unheardLineFor } from "@/lib/unheardLine";
import { noteListeningActivity } from "@/lib/turnActivity";
import { computeVoiceVerdict } from "@/lib/voiceMatch";
import { setVoiceMatchVerdict, voiceMatchSessionKey } from "@/lib/voiceMatchVerdict";
import { attachHearSampler } from "@/lib/hearSampler";
import { classifyWindow } from "@/lib/hearStack";
import { createHearState, decideSoundEvent } from "@/lib/hear";
import { notifySoundEvent } from "@/lib/hearNotify";
import { ambientAllowedFor, DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";
import { listenForVoiceTone } from "@/lib/voiceToneHeard";
import { parseVoiceWaitMs, withVoiceWait } from "@/lib/voiceWait";
import { VOICE_WAIT_KEY } from "@/settings/voiceKeys";

export const sttRoutes = apiRouter();

const SESSION_CONFIG = { sampleRate: 16_000, silenceTimeoutS: 0.75, partialIntervalS: 1.5 };
const robotSttSockets = new Set<{ close(code: number, reason: string): void }>();

export function closeRobotSttSockets(): void {
  for (const socket of robotSttSockets) socket.close(4403, "robots_off");
  robotSttSockets.clear();
}

// WS handshake itself has no cookie-friendly way to fail with a JSON
// body, so auth is checked as a real precondition (requireAuth's own
// middleware, same as every other route) - a rejected upgrade never
// reaches the socket lifecycle below at all.
sttRoutes.get(
  "/stream",
  requireAuth,
  upgradeWebSocket((c) => {
    let session: SttSession | null = null;
    let ended = false;
    let sampler: ReturnType<typeof attachHearSampler> = null;
    let speaking = false;
    let hearState = createHearState();
    const pendingPcm: Float32Array[] = [];
    let unregister: (() => void) | null = null;
    let trackedRobotSocket: { close(code: number, reason: string): void } | undefined;
    const sessionToken = getCookie(c, "session");
    const deviceId = sessionToken ? resolveSessionDeviceId(sessionToken) : null;
    const socketDevice = deviceId ? getDeviceById(deviceId) : null;
    const isRobot = socketDevice?.kind === "robot";
    // Spoken approval of one coding card: bound when the microphone opens, so a card that appears later is never answered by these words.
    const approveSession = c.req.query("coding_session"), approveRequest = c.req.query("coding_request");
    const approval = sessionToken && approveSession && approveRequest ? openSpokenApproval(c.get("person"), approveSession, approveRequest, socketDevice?.kind ?? null) : null;
    return {
      onOpen(_evt, ws) {
        // (plan F19) Deleting the device ends this socket; nothing still in flight is heard.
        if (deviceId) unregister = registerDuplexSocket(deviceId, () => { ended = true; session?.close(); session = null; ws.close(4003, "device session revoked"); });
        if (deviceId && socketDevice) {
          try {
            sampler = attachHearSampler({
              deviceId, person: c.get("person"), deviceKind: socketDevice.kind, sampleRate: SESSION_CONFIG.sampleRate,
              isAllowed: (person) => ambientAllowedFor(deviceId, person, {
                householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY),
                deviceMode: getDeviceSettingValue(deviceId, DEVICE_AMBIENT_KEY), deviceKind: socketDevice.kind,
              }),
              speaking: () => speaking,
              classify: classifyWindow,
              decide: (events, now, id) => { const result = decideSoundEvent(events, hearState, now, id); hearState = result.state; return result.event; },
              notify: notifySoundEvent,
            });
          } catch { sampler = null; }
        }
        if (isRobot) {
          trackedRobotSocket = { close: (code, reason) => ws.close(code, reason) };
          robotSttSockets.add(trackedRobotSocket);
          if (!robotsEnabled()) trackedRobotSocket.close(4403, "robots_off");
        }
        void getEndpointer().then((endpointer) => {
          if (ended) return;
          // Edge partials carry the unfinished marker used by speculative start.
          const base = { ...SESSION_CONFIG, turnEnd: scoreEdgePartial };
          const person = c.get("person");
          // HOME-12: the person's own wait length scales the end-of-speech timers; Normal leaves them as they were.
          const waitMs = parseVoiceWaitMs(getPersonSettingValue(person, VOICE_WAIT_KEY));
          const config = withVoiceWait(endpointer
            ? { ...base, silenceTimeoutS: 0.4, endpointing: { endpointer, holdS: 0.8 } }
            : base, waitMs);
          const shouldCaptureClip = person.role !== "child" && person.role !== "guest" ? () => getPersonSettingValue(person, "person.voice.match") === true && countLiveVoicePrintsForPerson(person.id) > 0 : undefined;
          const toneEnabled = (isRobot && deviceId ? robotHearsTone(deviceId) : getHouseholdSettingValue("voice.tone_hints") === true) && isStackConfigured();
          const captureClip = shouldCaptureClip || toneEnabled ? () => toneEnabled || shouldCaptureClip?.() === true : undefined;
          const onSpeechClip = captureClip ? (clip: Float32Array, sampleRate: number) => {
            if (toneEnabled) void listenForVoiceTone(voiceMatchSessionKey(c.get("sessionId"), person.id), clip, sampleRate, getStackClient());
            if (!shouldCaptureClip?.()) return;
            // This is intentionally fire-and-forget: STT and the person-facing turn never fail on matching.
            const pending = computeVoiceVerdict({ person, clip, sampleRate });
            setVoiceMatchVerdict(voiceMatchSessionKey(c.get("sessionId"), person.id), pending);
          } : undefined;
          session = new SttSession({ ...config, ...(onSpeechClip ? { onSpeechClip, shouldCaptureClip: captureClip } : {}) }, (msg) => {
            if (msg.t === "vad") speaking = msg.speaking;
            // LISTEN-GATE-01: the person is talking in an open call, so background model work (the memory judge) waits.
            if ((msg.t === "vad" && msg.speaking) || msg.t === "final") noteListeningActivity();
            if (msg.t === "no_speech" && "heard_sound" in msg) {
              const line = unheardLineFor(c.get("person"), deviceId);
              ws.send(JSON.stringify(line ? { ...msg, line } : msg));
              return;
            }
            const answered = msg.t === "final" ? approval?.hear(msg.v) : null;
            ws.send(JSON.stringify(answered ? { ...msg, approval: answered } : msg));
          });
          for (const frame of pendingPcm) session.pushPcm(frame);
          pendingPcm.length = 0;
          ws.send(JSON.stringify({ t: "ready" }));
        });
      },
      onMessage(evt, ws) {
        if (!session && (typeof evt.data === "string" || evt.data instanceof ArrayBuffer)) {
          // Hold messages that arrive before the optional lookup settles.
          if (evt.data instanceof ArrayBuffer && evt.data.byteLength % 4 === 0 && !(isRobot && deviceId && robotMuted(deviceId))) {
            pendingPcm.push(new Float32Array(evt.data));
          }
          return;
        }
        if (!session) return;
        if (typeof evt.data === "string") {
          try {
            const parsed = JSON.parse(evt.data) as { t?: string; reply_id?: unknown; ms?: unknown; stt_ms?: unknown; first_playback_ms?: unknown; first_sentence_ms?: unknown; cue_playback_ms?: unknown; head_ms?: unknown; offer_ms?: unknown; emit_ms?: unknown; ctx_enqueue?: unknown; ctx_emit?: unknown; turn_id?: unknown };
            if (parsed.t === "end") session.end();
            else if (parsed.t === "played_ms" && typeof parsed.reply_id === "string" && parsed.reply_id.trim().length > 0 && typeof parsed.ms === "number" && Number.isFinite(parsed.ms) && parsed.ms >= 0 && Object.keys(parsed).length === 3) {
              session.notePlayback(parsed.reply_id, parsed.ms, Date.now());
            }
            else {
              const timing = VoiceTimingMessageSchema.safeParse(parsed);
              if (timing.success) {
                const value = timing.data;
                const record = findVoiceTiming(value.turn_id);
                if (value.first_sentence_ms !== undefined) {
                  setVoiceTiming(record, "first_sentence_ms", value.first_sentence_ms);
                  // Both stamps are known here: the first sentence time and the final transcript wait (this message's stt_ms), so the
                  // before/after-the-final mark can be stored for the report (negative when the sentence was ready first).
                  if (record) setFirstSentenceBeforeFinal(record, value.first_sentence_ms - (typeof record.stt_ms === "number" ? record.stt_ms : value.stt_ms));
                }
                if (value.first_playback_ms !== undefined) setVoiceTiming(record, "first_playback_ms", value.first_playback_ms);
                if (value.cue_playback_ms !== undefined) setCuePlaybackTiming(record, value.cue_playback_ms);
                attachSpeechTiming(value.turn_id, { head_ms: value.head_ms, offer_ms: value.offer_ms, emit_ms: value.emit_ms, ctx_enqueue: value.ctx_enqueue, ctx_emit: value.ctx_emit });
                // STT-SMARTTURN-01: client labels and counts for speculative start.
                setVoiceOutcome(record, { speculative: value.speculative, early_release_ms: value.early_release_ms, edge_partials: value.edge_partials, echo_drops: value.echo_drops, barge_pause_ms: value.barge_pause_ms, barge_gate_blocked_ms: value.barge_gate_blocked_ms, barge_since_reply_ms: value.barge_since_reply_ms, barge_paused: value.barge_paused, barge_outcome: value.barge_outcome });
              }
            }
          } catch {
            ws.send(JSON.stringify({ t: "error", v: voiceFailureLine("listening_engine", { minor: false, canOpenRepairs: true }) }));
          }
          return;
        }
        // hono/bun's own adapter already unwraps Bun's raw Buffer message
        // to its underlying ArrayBuffer before this handler ever sees it
        // (websocket.js: `message.buffer`) - Blob (the other half of
        // WSMessageReceive's type) is a browser-client shape that never
        // occurs server-side under Bun.
        if (!(evt.data instanceof ArrayBuffer)) return;
        if (isRobot && deviceId && robotMuted(deviceId)) return;
        // A code review (2026-09-06) found this threw an uncaught
        // RangeError (verified live) for a frame whose byte length isn't
        // a multiple of 4 - a truncated or buggy-client frame silently
        // killed the whole stream (Bun's message handler doesn't recover
        // from a thrown error mid-callback), with no {t:"error"} ever
        // reaching the client, unlike the REST route's own decodeWav()
        // try/catch below.
        if (evt.data.byteLength % 4 !== 0) {
          ws.send(JSON.stringify({ t: "error", v: voiceFailureLine("listening_engine", { minor: false, canOpenRepairs: true }) }));
          return;
        }
        session.pushPcm(new Float32Array(evt.data));
        try { sampler?.pushPcm(new Float32Array(evt.data)); } catch { /* ambient sensing never affects voice */ }
      },
      onClose() {
        unregister?.();
        if (trackedRobotSocket) robotSttSockets.delete(trackedRobotSocket);
        ended = true;
        pendingPcm.length = 0;
        sampler?.close(); sampler = null;
        session?.close();
        session = null;
      },
    };
  }),
);

// A one-shot, non-streaming transcription of a complete WAV upload -
// push-to-talk's simpler fallback (record the whole press, upload once)
// and what the fixture-WAV acceptance test below exercises. Raw body,
// not multipart: the client already has the complete file in memory by
// the time it uploads (unlike voiceRoutes' /cloned, which is a browser
// form with a label field alongside the audio), so there's no second
// field to carry and a raw `audio/wav` body avoids a multipart parse
// for what is, on this route, just bytes in and JSON out.
const sttTranscribeRoute = createRoute({
  method: "post",
  path: "/transcribe",
  tags: ["Voice"],
  summary: "Transcribe a WAV file",
  description:
    "One-shot, non-streaming transcription of a complete WAV upload. " +
    "Takes a raw audio/wav body (not multipart) and returns the transcribed text.",
  middleware: [requireAuth] as const,
  request: {
    body: { content: { "audio/wav": { schema: z.string().openapi({ format: "binary" }) } } },
  },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ text: z.string() }) } },
      description: "The transcribed text.",
    },
    ...errorResponses({ 400: "Not a supported WAV file", 401: "Not signed in", 503: "Transcription unavailable" }),
  },
});

sttRoutes.openapi(sttTranscribeRoute, async (c) => {
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  let decoded: { samples: Float32Array; sampleRate: number };
  try {
    decoded = decodeWav(bytes);
  } catch (err) {
    return c.json({ error: `not a supported WAV file: ${(err as Error).message}` }, 400);
  }
  try {
    const text = await transcribeUtterance(decoded.samples, decoded.sampleRate);
      return c.json({ text } satisfies SttTranscribeResponse, 200);
  } catch (err) {
    return c.json({ error: `transcription unavailable: ${(err as Error).message}` }, 503);
  }
});

// Mounted under /api/voice (app.ts) alongside the wake-word status
// route this mirrors - GET /api/voice/stt/status, not GET /api/stt/status,
// so every "what voice capability is available" check lives under one
// path prefix.
export const sttStatusRoutes = apiRouter();

const sttStatusRoute = createRoute({
  method: "get",
  path: "/stt/status",
  tags: ["Voice"],
  summary: "Stack speech to text status",
  description:
    "The configured Stack's speech to text role state. The legacy asset fields remain for response compatibility.",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            installed: z.boolean(),
            stackState: z.enum(["notInstalled", "installed", "loaded", "ready", "offline"]),
            sileroInstalled: z.boolean().describe("Deprecated Home VAD asset flag; always false."),
            moonshineInstalled: z.boolean().describe("Deprecated Home recognizer asset flag; always false."),
            recognizerLoaded: z.boolean().describe("Deprecated Home recognizer state; always false."),
          }),
        },
      },
      description: "Stack role state with legacy asset fields fixed to false.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});

sttStatusRoutes.openapi(sttStatusRoute, async (c) => {
  let roleState: "notInstalled" | "installed" | "loaded" | "ready" | "offline" = "offline";
  if (isStackConfigured()) {
    try {
      const { roles } = await getStackClient().roles();
      const sttRole = roles.find((role) => role.id === "stt");
      roleState = sttRole?.state.state ?? "notInstalled";
    } catch {
      roleState = "offline";
    }
  }
  return c.json({
    installed: roleState === "ready" || roleState === "installed" || roleState === "loaded",
    stackState: roleState,
    sileroInstalled: false, // Home's retained VAD asset is not an STT engine install.
    moonshineInstalled: false, // Home no longer owns the transcription model.
    recognizerLoaded: false, // The recognizer runs in the Stack.
  } satisfies SttStatusResponse & { stackState: typeof roleState }, 200);
});
