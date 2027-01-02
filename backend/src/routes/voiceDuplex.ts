import { listenMessage, replyExpected } from "@/lib/robotReplyExpected";
import { HTTPException } from "hono/http-exception";
import { GO_ON_CUE_CAPABILITY, PLAYOUT_BUFFER_CAPABILITY, REPLY_MOOD_CAPABILITY } from "@/lib/robotAddressedCue";
import { upgradeWebSocket } from "hono/bun";
import { requireAuth } from "@/middleware/auth";
import { apiRouter } from "@/lib/openapi";
import { forgetScene } from "@/lib/robotVision";
import { createDuplexSession, type DuplexDeps, type DuplexSession } from "@/lib/duplexSession";
import { getDeviceById } from "@/lib/devices";
import { claimRobotLine } from "@/lib/robotLineClaim";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { registerClipLink } from "@/lib/music/dialogueClips";
import { noteDuplexConnection, registerDuplexSocket } from "@/lib/duplexUsage";
import { OVERHEARD_MAX_CLIP_MS } from "@/settings/robotOverheardKeys";
import { registerRobotAimer } from "@/lib/findAim";
import { sourceLabelerFor } from "@/lib/robotSourceLabel";
import { PerceptionSource } from "@maipai/spec/gen/ts/perception-source.js";

export const voiceDuplexRoutes = apiRouter();

export const voiceDuplexConfig: {
  /** Kept for callers that read it: true when full duplex (talking over a reply) is on. Off is take-turns, not a closed route. */
  isEnabled: () => boolean;
  makeDeps: null | ((actor: PersonRow, deviceId?: string) => DuplexDeps);
} = {
  isEnabled: () => getHouseholdSettingValue("voice.duplex") === true,
  // Only a real socket takes lines: two robots in one home hear the same sentence, and one of them answers.
  makeDeps: (actor: PersonRow, deviceId?: string) => ({
    ...makeDuplexDeps(actor, undefined, deviceId),
    ...(deviceId && getDeviceById(deviceId)?.kind === "robot" ? { claimLine: (text: string) => claimRobotLine(deviceId, text) } : {}),
  }),
};

const TICK_INTERVAL_MS = 20;
/** A text frame longer than this carries noise, not one evidence sample. */
const EVIDENCE_MAX_CHARS = 4096;
/** Close code for a session that failed while handling one socket. */
const SESSION_ERROR_CODE = 1011;

/** One line describing whatever threw, for the session error log. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDuplexSocket(
  deps: DuplexDeps,
  ws: { send(data: string | ArrayBuffer): void; close?(code?: number, reason?: string): void },
  /** Each direction reading the robot sends, for a caller that keeps where the room's voices are. */
  onDirection?: (rad: number) => void,
): { message(data: string | ArrayBuffer): void; tick(): void; close(): void } {
  let session: DuplexSession | null = null;
  let closed = false;
  /** Stops the floor messages to this socket. */
  let stopFloor: (() => void) | null = null;

  const sendJson = (payload: unknown): void => {
    ws.send(JSON.stringify(payload));
  };

  const sendEvent = (event: unknown): void => {
    if (event instanceof Uint8Array) {
      ws.send(event.buffer.slice(event.byteOffset, event.byteOffset + event.byteLength) as ArrayBuffer);
      return;
    }
    sendJson(event);
  };

  const ensureSession = (): DuplexSession => {
    if (!session) {
      session = createDuplexSession(deps, sendEvent);
    }
    return session;
  };

  let softWoke = false;
  /** Room readings are read only from a bot this socket asked for them. */
  let roomAsked = false;

  /** REPLY-EXPECTED-01: a line the robot said by itself. The gate hears of it; when it asks a question the robot is told to keep listening. */
  const robotSaid = (said: string): void => {
    const text = said.trim().slice(0, 400);
    try { deps.robotSaid?.(text); } catch { /* the gate keeps what it had */ }
    if (replyExpected(text)) sendJson(listenMessage());
  };

  /** Log the failure, drop this session, and close only this socket. */
  const failSession = (error: unknown): void => {
    console.warn(`[duplex] session error: ${describeError(error)}`);
    closed = true;
    stopFloor?.();
    stopFloor = null;
    try {
      session?.close();
    } catch (closeError) {
      console.warn(`[duplex] session close failed: ${describeError(closeError)}`);
    }
    session = null;
    try {
      ws.close?.(SESSION_ERROR_CODE, "session error");
    } catch (closeError) {
      console.warn(`[duplex] socket close failed: ${describeError(closeError)}`);
    }
  };

  return {
    message(data) {
      if (closed) return;
      try {
        if (typeof data !== "string") {
          // Binary frames are raw PCM s16le, 16 kHz mono.
          ensureSession().audio(new Int16Array(data));
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          // Bad JSON is ignored.
          return;
        }
        if (parsed === null || typeof parsed !== "object") return;
        const record = parsed as Record<string, unknown>;
        if (record.type === "hello") {
          roomAsked = deps.wantsRoom?.() === true;
          sendJson({ type: "session_start", accepts: ["source_evidence_v2", ...(roomAsked ? ["source_evidence_room"] : [])] });
          // The floor: its state now (with how long Home may take to answer a quiet wake), then every change, so the robot's listening
          // signs show exactly when a line will be answered. A robot that does not know the message ignores it.
          if (deps.robotFloor && !stopFloor) {
            sendJson(deps.robotFloor.message());
            stopFloor = deps.robotFloor.subscribe((message) => { if (!closed) { try { sendJson(message); } catch { /* the socket is gone */ } } });
          }
          const geometry = PerceptionSource.shape.geometry.safeParse(record.geometry);
          if (geometry.success && geometry.data) deps.setGeometry?.(geometry.data);
          // SOFT-WORD-01: a robot that woke for its name in a sentence says so; it is not a wake word, the overheard clip that follows is judged.
          softWoke = record.woke === "soft_word";
          // However the person woke it, what they say next is theirs: the listening is told, so their line ends when their voice stops.
          if (record.woke === "wake_word" || record.woke === "antenna" || record.woke === "soft_word") { try { deps.transcribe.wake?.(); } catch { /* listening goes on as before */ } }
          // A bot declares what it implements: `reply_mood` asks for the mood of each reply (additive; absent means none is sent).
          if (Array.isArray(record.capabilities) && record.capabilities.includes(REPLY_MOOD_CAPABILITY)) ensureSession().setReplyMood(true);
          if (Array.isArray(record.capabilities) && record.capabilities.includes(GO_ON_CUE_CAPABILITY)) ensureSession().setGoOnCue(true);
          if (Array.isArray(record.capabilities) && record.capabilities.includes(PLAYOUT_BUFFER_CAPABILITY)) ensureSession().setPlayoutBuffer(true);
          // endpoint is any string; device may be absent. `woke` is optional: how a person just woke this robot.
          // REPLY-EXPECTED-01: a line the robot said by itself just before this session (an announce). The gate then knows what the
          // person may be answering; a question gets the reply window like any other spoken question.
          if (typeof record.said === "string" && record.said.trim()) robotSaid(record.said);
          // `wake_rad`: where the wake word was said, in the frame of a `direction` message. Optional; an older robot sends none.
          const wakeRad = typeof record.wake_rad === "number" && Number.isFinite(record.wake_rad) && record.wake_rad >= 0 && record.wake_rad <= 2 * Math.PI ? record.wake_rad : undefined;
          if (record.woke === "wake_word" || record.woke === "antenna") deps.woke?.(record.woke === "wake_word" ? wakeRad : undefined);
          else if (record.woke === "stare") deps.stareWoke?.(); // the setting decides
          return;
        }
        if (record.type === "handled") {
          // ONE-WIRE-04: the robot answered the last line itself (a local phrase). Home drops its reply and says the robot's line, if it sent one.
          ensureSession().handled(typeof record.say === "string" ? record.say : undefined, record.retry === true);
          return;
        }
        if (record.type === "said") {
          if (typeof record.text === "string" && record.text.trim()) robotSaid(record.text);
          return;
        }
        if (record.type === "woke") {
          // Look to wake: the robot saw somebody hold a look at it during this conversation. The setting decides.
          if (record.woke === "stare") deps.stareWoke?.();
          // The wake word or a tap in the middle of a conversation opens the floor again; the session is not restarted.
          else if (record.woke === "wake_word" || record.woke === "antenna") {
            const rad = typeof record.wake_rad === "number" && Number.isFinite(record.wake_rad) && record.wake_rad >= 0 && record.wake_rad <= 2 * Math.PI ? record.wake_rad : undefined;
            deps.woke?.(record.woke === "wake_word" ? rad : undefined);
            try { deps.transcribe.wake?.(); } catch { /* listening goes on as before */ }
          }
          return;
        }
        if (record.type === "overheard") {
          // OVERHEARD-01: the next (started - ended) ms of audio frames are a clip the robot kept before the look. Unreadable: ignored, no frames expected.
          const started = record.started_ms_ago;
          const ended = record.ended_ms_ago;
          if (typeof started !== "number" || typeof ended !== "number" || !Number.isFinite(started) || !Number.isFinite(ended)) return;
          if (ended < 0 || started <= ended || started > OVERHEARD_MAX_CLIP_MS) return;
          const soft = softWoke || record.woke === "soft_word";
          softWoke = false; // spent by the clip it belongs to: a later clip on this socket is a look wake's
          ensureSession().overheard({ startedMsAgo: started, endedMsAgo: ended }, soft ? "soft_word" : undefined);
          return;
        }
        if (record.type === "trace") {
          // ROBOT-TRACE-01: the robot reports its own stages for a trace Home gave it.
          if (typeof record.id === "string" && typeof record.stage === "string") ensureSession().robotTrace(record.id, record.stage, typeof record.reason === "string" ? record.reason : undefined);
          return;
        }
        if (record.type === "played") {
          const generation = record.generation;
          const ms = record.ms;
          if (typeof generation !== "number" || typeof ms !== "number") return;
          ensureSession().played(generation, ms);
          return;
        }
        if (record.type === "direction") {
          const rad = record.rad;
          if (typeof rad === "number" && Number.isFinite(rad) && rad >= 0 && rad <= 2 * Math.PI) { ensureSession().direction(rad); onDirection?.(rad); }
          return;
        }
        if (record.type === "evidence") {
          // One sample per frame; an oversized frame is dropped whole.
          if (data.length > EVIDENCE_MAX_CHARS) return;
          if (record.source !== null && typeof record.source === "object") {
            if (roomAsked) deps.roomReading?.(record.source);
            ensureSession().evidence(record.source);
          }
          return;
        }
      } catch (error) {
        failSession(error);
      }
    },
    tick() {
      if (closed) return;
      try {
        session?.tick();
      } catch (error) {
        failSession(error);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      stopFloor?.();
      stopFloor = null;
      session?.close();
      session = null;
    },
  };
}

// WS handshake itself has no cookie-friendly way to fail with a JSON
// body, so auth is checked as a real precondition (requireAuth's own
// middleware, same as every other route) - a rejected upgrade never
// reaches the socket lifecycle below at all.
voiceDuplexRoutes.get(
  "/duplex",
  requireAuth,
  upgradeWebSocket((c) => {
    const makeDeps = voiceDuplexConfig.makeDeps;
    if (!makeDeps) {
      throw new HTTPException(404, { message: "Voice duplex is not available." });
    }
    const deviceId = c.get("deviceId");
    const deps = makeDeps(c.get("person") as PersonRow, deviceId);
    let handle: ReturnType<typeof createDuplexSocket> | null = null;
    let unlinkClips: (() => void) | null = null;
    let unregister: (() => void) | null = null;
    let forgetAimer: (() => void) | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    return {
      onOpen(_e, ws) {
        try {
          if (deviceId) { forgetScene(deviceId); noteDuplexConnection(deviceId); }   // a new conversation never sees an earlier one's pictures; FIX-01 counts who still rides this wire
          handle = createDuplexSocket(deps, ws, deviceId ? (rad) => sourceLabelerFor(deviceId).noteDirection(rad) : undefined);
          // Home can turn this bot's head for one picture: at a screen a person asked about, or at a voice the room map cannot explain.
          if (deviceId) forgetAimer = registerRobotAimer(deviceId, (message) => ws.send(JSON.stringify(message)));
          // The handle closes first: frames already in flight from a deleted device are not heard.
          if (deviceId) unregister = registerDuplexSocket(deviceId, () => { handle?.close(); ws.close(4003, "device session revoked"); });
          if (deviceId) unlinkClips = registerClipLink(deviceId, (message) => ws.send(JSON.stringify(message)));
          timer = setInterval(() => {
            try {
              handle?.tick();
            } catch (error) {
              console.warn(`[duplex] session error: ${describeError(error)}`);
            }
          }, TICK_INTERVAL_MS);
        } catch (error) {
          console.warn(`[duplex] session error: ${describeError(error)}`);
          try {
            ws.close(SESSION_ERROR_CODE, "session error");
          } catch {
            // The socket is already gone; nothing left to close.
          }
        }
      },
      onMessage(evt, ws) {
        try {
          handle?.message(evt.data as string | ArrayBuffer);
        } catch (error) {
          console.warn(`[duplex] session error: ${describeError(error)}`);
          try {
            ws.close(SESSION_ERROR_CODE, "session error");
          } catch {
            // The socket is already gone; nothing left to close.
          }
        }
      },
      onClose() {
        if (timer) clearInterval(timer);
        timer = null;
        unlinkClips?.();
        unregister?.();
        forgetAimer?.();
        handle?.close();
        handle = null;
      },
    };
  }),
);
