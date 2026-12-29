import type { DictationAdapter } from "@assistant-ui/react";
import { i18n } from "@lingui/core";
import { setDictationProblem } from "@/lib/voice/dictationProblem";
import { MicCaptureError, primeMicAudio, startMicCapture, type MicCaptureErrorKind, type MicCaptureHandle } from "@/lib/voice/mic-capture";
import type { SttSocket, SttSocketHandlers } from "@/lib/voice/sttSocket";
import type { SttServerMessage } from "@/lib/voice/sttContract";
import type { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";
import { readMicDevicePreference, clearMicDevicePreference } from "@/lib/voice/micDevicePreference";
import { createLevelMeter, type LevelMeter } from "@/lib/voice/audioLevelMeter";

type SpeechResult = { transcript: string; isFinal?: boolean };

// The same Set-based subscribe/notify shape, once, rather than three
// near-identical copies (a code review, 2026-09-06) - `onSpeechStart`,
// `onSpeechEnd` and `onSpeech` each just add/remove/notify a callback
// set of their own type.
function createCallbackSet<T>() {
  const callbacks = new Set<(arg: T) => void>();
  return {
    subscribe(callback: (arg: T) => void) {
      callbacks.add(callback);
      return () => callbacks.delete(callback);
    },
    notify(arg: T) {
      for (const cb of callbacks) cb(arg);
    },
  };
}

export interface SttDictationDeps {
  /** `createSttSocket` (`sttSocket.ts`, the real `WS /api/stt/stream`); a test passes `createMockSttSocket` with a fixture -
   * this file never knows or cares which. */
  createSocket: (handlers: SttSocketHandlers) => SttSocket;
  /** Barge-in (session-e-ui-and-docs.md step 4): the server's own VAD
   * saying the household member started speaking while an earlier reply
   * is still speaking stops it immediately, via the mechanism
   * `sentenceSpeechScheduler.stop()` already exists for (its own doc
   * comment names barge-in as the reason). A ref, not the scheduler
   * itself: ChatPage.tsx creates a fresh scheduler per turn, so this
   * adapter (created once) always reaches whichever one is current. */
  turnSchedulerRef: { current: SentenceSpeechScheduler | null };
  /** Called once a `final` message's transcript has already been pushed
   * into the composer via `onSpeech`, AND this session has already
   * finished - `DictationAdapter.Session` has no reference to the
   * composer runtime to call `send()` itself (ChatPage.tsx's
   * `SttAutoSend` is the component that does, via `useAui()`, the
   * documented way to reach it from inside the runtime tree). Order
   * matters here (see the `case "final"` comment below): calling this
   * before this session has finished lets `aui.composer.send()`
   * reentrantly cancel this same still-active session first. */
  onFinalReady: () => void;
  /** DICT-01 (Jesse: "the mic button must show the hub's own not-
   * installed state... never a dead button", the same rule
   * localImageAttachmentAdapter.ts's own capability check already
   * follows for vision). Read fresh on every `listen()` call, not
   * cached at adapter-creation time, since an install can finish while
   * the composer is already mounted. Defaults to `true` so a caller
   * that never wires this (every existing test) keeps today's
   * behavior. */
  sttInstalled?: () => boolean;
  /** Called instead of opening a socket at all when `sttInstalled()` is
   * false - the page owns how to show it (a toast, today), the adapter
   * only knows the socket has no assets to talk to. */
  onNotInstalled?: () => void;
  /** VOICE-LIVE-04: called with a live `LevelMeter` (`audioLevelMeter.ts`,
   * the identical AnalyserNode-over-the-mic mechanism VOICE-LIVE-02's own
   * live voice session already uses) the moment real capture begins,
   * `null` once this session ends - `composerDictationWaveform.tsx`
   * polls its `read()` to animate the composer's bars, without a second
   * `getUserMedia` call. **Not** `react-audio-visualize`'s own
   * `LiveAudioVisualizer`, as the row first named: verified broken (a
   * bare import crashes) against this stack's React 19 - the package's
   * bundled dev-mode `react-jsx-runtime` shim reads an internals shape
   * React 19 removed, and it has had no release since 2024-09. Named as
   * a gap, the fallback the platform standard itself names for exactly
   * this case: the smallest composition of already-shipped parts (the
   * native `AnalyserNode`, `audioLevelMeter.ts` already proven by
   * VOICE-LIVE-02) rather than a broken dependency or hand-rolled FFT
   * drawing. */
  onLevelMeter?: (meter: LevelMeter | null) => void;
  /** Shows the person what went wrong and what to do about it. Defaults to the card beside the composer. */
  onProblem?: (line: string) => void;
  /** How long stop() keeps the mic open for the end of the last word. */
  stopTailMs?: number;
  /** How long stop() waits for the hub's final transcript. */
  stopTimeoutMs?: number;
}

const STOP_TAIL_MS = 250;
const STOP_TIMEOUT_MS = 8_000;
/** Audio held while the hub connects: 30 s of 16 kHz samples, oldest dropped first. */
const MAX_PENDING_SAMPLES = 16_000 * 30;

function micProblemLine(kind: MicCaptureErrorKind): string {
  switch (kind) {
    case "denied":
      return i18n._({ id: "Home can't use your microphone. Allow microphone access for this page in your browser, then tap the microphone again.", message: "Home can't use your microphone. Allow microphone access for this page in your browser, then tap the microphone again." });
    case "insecure":
      return i18n._({ id: "The browser only allows the microphone on a secure address. Open Home at its https address, then try again.", message: "The browser only allows the microphone on a secure address. Open Home at its https address, then try again." });
    case "not_found":
      return i18n._({ id: "No microphone was found. Plug one in or choose another, then tap the microphone again.", message: "No microphone was found. Plug one in or choose another, then tap the microphone again." });
    case "in_use":
      return i18n._({ id: "Another app is using the microphone. Close it, then tap the microphone again.", message: "Another app is using the microphone. Close it, then tap the microphone again." });
    default:
      return i18n._({ id: "The microphone could not start. Reload the page, then tap the microphone again.", message: "The microphone could not start. Reload the page, then tap the microphone again." });
  }
}

// The composer's push-to-talk mic button (session-e-ui-and-docs.md step
// 4), wired as a real `DictationAdapter` rather than a hand-built button
// beside the composer: `thread.aui.tsx` already renders a fully styled
// Dictate/StopDictation/DictationTranscript UI, invisible today only
// because `thread.capabilities.dictation` was never true (no adapter
// configured) - this is that adapter, modeled on @assistant-ui/core's own
// `WebSpeechDictationAdapter` (browser SpeechRecognition) but backed by
// C's real STT contract instead of the Web Speech API, which has no
// concept of a MaiPai-trained wake word, a household's own STT engine
// choice, or server-side VAD.
export function createSttDictationAdapter(deps: SttDictationDeps): DictationAdapter {
  return {
    listen(): DictationAdapter.Session {
      const speechStart = createCallbackSet<void>();
      const speechEnd = createCallbackSet<SpeechResult>();
      const speech = createCallbackSet<SpeechResult>();
      // A new try replaces whatever the last one said.
      setDictationProblem("");
      let micHandle: MicCaptureHandle | null = null;
      let socket: SttSocket | null = null;
      let levelMeter: LevelMeter | null = null;
      let ended = false;
      let socketReady = false;
      let stopping: Promise<void> | null = null;
      let endWanted = false;
      let tailTimer: ReturnType<typeof setTimeout> | undefined;
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      let settleStop: () => void = () => {};
      // Speech that arrives before the hub is ready waits here, so the first words are not lost.
      let pending: Float32Array[] = [];
      let pendingSamples = 0;

      const session: DictationAdapter.Session = {
        status: { type: "starting" },
        stop() {
          return stop();
        },
        cancel() {
          finish("cancelled");
        },
        onSpeechStart: speechStart.subscribe,
        onSpeechEnd: speechEnd.subscribe,
        onSpeech: speech.subscribe,
      };

      // DICT-01: assets missing is checked BEFORE any socket opens - a
      // household mic-permission prompt for a session already doomed to
      // fail would undercut "fails fast and honestly" the same way the
      // "wait for ready before starting the mic" rule above already
      // protects against, and the STT route itself never checks this
      // (routes/stt.ts's onOpen creates a session unconditionally).
      if (deps.sttInstalled?.() === false) {
        deps.onNotInstalled?.();
        session.status = { type: "ended", reason: "error" };
        return session;
      }

      const report = deps.onProblem ?? setDictationProblem;

      function finish(reason: "stopped" | "cancelled" | "error", result?: SpeechResult): void {
        if (ended) return;
        ended = true;
        clearTimeout(tailTimer);
        clearTimeout(stopTimer);
        pending = [];
        session.status = { type: "ended", reason };
        micHandle?.stop();
        socket?.close();
        levelMeter?.stop();
        levelMeter = null;
        deps.onLevelMeter?.(null);
        speechEnd.notify(result ?? { transcript: "" });
        settleStop();
      }

      function fail(line: string): void {
        if (ended) return;
        report(line);
        finish("error");
      }

      function onFrame(frame: Float32Array): void {
        if (ended) return;
        if (socketReady) {
          socket?.sendAudio(frame);
          return;
        }
        pending.push(frame);
        pendingSamples += frame.length;
        while (pendingSamples > MAX_PENDING_SAMPLES) pendingSamples -= pending.shift()?.length ?? 0;
      }

      // "Running" is what tells the person to talk, so it waits for both the hub and the microphone.
      function maybeRunning(): void {
        if (ended || stopping || !socketReady || !micHandle || session.status.type === "running") return;
        session.status = { type: "running" };
        speechStart.notify();
      }

      function sendEnd(): void {
        endWanted = false;
        if (socket?.end) socket.end();
        else finish("stopped");
      }

      // Stop keeps the mic open for the last syllable, then asks the hub for what it has and waits for it.
      function stop(): Promise<void> {
        if (ended) return Promise.resolve();
        if (stopping) return stopping;
        // No microphone yet means nothing was captured: there is nothing to wait for.
        if (!micHandle) {
          finish("stopped");
          return Promise.resolve();
        }
        stopping = new Promise<void>((resolve) => {
          settleStop = resolve;
        });
        tailTimer = setTimeout(() => {
          micHandle?.stop();
          micHandle = null;
          if (socketReady) sendEnd();
          else endWanted = true;
        }, deps.stopTailMs ?? STOP_TAIL_MS);
        stopTimer = setTimeout(() => {
          report(
            i18n._({ id: "Home did not answer in time, so the last words may be missing. Check the text before you send it.", message: "Home did not answer in time, so the last words may be missing. Check the text before you send it." }),
          );
          finish("stopped");
        }, deps.stopTimeoutMs ?? STOP_TIMEOUT_MS);
        return stopping;
      }

      // DICT-01: the real wire shape (SttWireEvent, sttContract.ts) uses
      // `t`/`v`, not `type`/`text` - this switch used to read a field no
      // server message ever carries, so it silently matched nothing and
      // mic capture never started (found via a headless-Chromium repro
      // with a fake mic device: the socket opened, "ready" arrived, and
      // nothing else ever happened - zero audio frames, empty composer,
      // no error, because nothing here ever ran).
      function onMessage(message: SttServerMessage): void {
        switch (message.t) {
          case "timing":
            break;
          case "ready":
            if (ended) break;
            socketReady = true;
            for (const frame of pending) socket?.sendAudio(frame);
            pending = [];
            pendingSamples = 0;
            if (endWanted) sendEnd();
            maybeRunning();
            break;
          case "vad":
            // Barge-in: the household member started talking while an
            // earlier reply was still speaking. `.stop()` is idempotent
            // (no-ops once already stopped, or once a fresh turn's own
            // scheduler replaced this one) - safe to call on every
            // `speaking: true`, not just the first.
            if (message.speaking) deps.turnSchedulerRef.current?.stop();
            break;
          case "partial":
            speech.notify({ transcript: message.v, isFinal: false });
            break;
          case "final": {
            // The hub took these words as the answer to the waiting approval card: they are not a message.
            if ("approval" in message && message.approval) {
              const nothing = { transcript: "", isFinal: true };
              speech.notify(nothing);
              finish("stopped", nothing);
              break;
            }
            speech.notify({ transcript: message.v, isFinal: true });
            // finish() BEFORE onFinalReady(), not after - reentrancy,
            // not just tidiness. Verified against @assistant-ui/core's
            // own composer-runtime-core.js: aui.composer.send() (which
            // onFinalReady() reaches via ChatPage.tsx's SttAutoSend)
            // calls THIS session's own cancel() synchronously, in the
            // same tick, before returning. Calling onFinalReady() first
            // (as an earlier version did) let that reentrant cancel()
            // run finish("cancelled") first, so this call landed second
            // and no-opped behind `if (ended) return` - every real send
            // reported the session's end reason as "cancelled" instead
            // of "stopped" (a code review, 2026-09-06, verified this
            // live against the library source, not just in theory).
            const result = { transcript: message.v, isFinal: true };
            // A person who pressed stop wants the words in the box, not sent.
            const manual = stopping !== null;
            finish("stopped", result);
            if (!manual) deps.onFinalReady();
            break;
          }
          case "no_speech":
            if (!ended && "heard_sound" in message && message.heard_sound) {
              report(
                message.line ?? i18n._({ id: "No words came through. Speak closer to the microphone and try again.", message: "No words came through. Speak closer to the microphone and try again." }),
              );
            }
            finish("stopped");
            break;
          // The real spec has a case this file's old, hand-guessed
          // contract never declared: a structured server-side error
          // (a transcription failure, say). It used to fall through
          // this switch unhandled, the identical silent-no-op shape the
          // "ready" bug had - the session would just sit open forever
          // showing "listening" with nothing happening.
          case "error":
            fail(message.v);
            break;
        }
      }

      socket = deps.createSocket({
        onMessage,
        onError: () => fail(i18n._({ id: "The connection to Home dropped while listening. Check the text, then tap the microphone again.", message: "The connection to Home dropped while listening. Check the text, then tap the microphone again." })),
      });

      // Capture starts with the tap, beside the connection, not after it. Priming first keeps Safari's audio context inside the gesture.
      primeMicAudio();
      const preferredDeviceId = readMicDevicePreference() ?? undefined;
      startMicCapture({
        onFrame,
        deviceId: preferredDeviceId,
        onSource: (context, source) => {
          // Ended before capture resolved: never hand out a meter nothing would stop.
          if (ended) return;
          levelMeter = createLevelMeter(context, source);
          deps.onLevelMeter?.(levelMeter);
        },
      })
        .then((handle) => {
          if (ended) {
            handle.stop();
            return;
          }
          micHandle = handle;
          maybeRunning();
        })
        .catch((error: unknown) => {
          // A chosen device that was unplugged would otherwise break dictation forever: clear it so the next try uses the default.
          const cause = error instanceof MicCaptureError ? error.cause : error;
          if (preferredDeviceId && cause instanceof DOMException && (cause.name === "OverconstrainedError" || cause.name === "NotFoundError")) {
            clearMicDevicePreference();
          }
          fail(micProblemLine(error instanceof MicCaptureError ? error.kind : "setup"));
        });

      return session;
    },
  };
}
