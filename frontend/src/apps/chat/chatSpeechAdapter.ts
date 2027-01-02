import type { SpeechSynthesisAdapter } from "@assistant-ui/react";
import { readAloudQueue } from "@/lib/readAloudPlayer";

/** The shipped ActionBarPrimitive.Speak/StopSpeaking wired to Home's read-aloud queue (W2-C): the reply is read sentence by sentence
 * through POST /api/tts, with the sentence bar (ReadAloudBar) showing where it is. The runtime tracks which message is speaking
 * (`s.message.speech`) from this adapter's status, so the kit's own primitives work without Home re-implementing that bookkeeping. */
/** `voiceId` (a Code session's companion) is spoken with; without it the hub picks the voice as before. */
export function createChatSpeechAdapter(voiceId?: string | null, queue: typeof readAloudQueue = readAloudQueue): SpeechSynthesisAdapter {
  return {
    speak(text: string): SpeechSynthesisAdapter.Utterance {
      const subscribers = new Set<() => void>();
      // An object property, so TypeScript does not narrow the status across the closures below.
      const state: { status: SpeechSynthesisAdapter.Status } = { status: { type: "starting" } };
      const setStatus = (next: SpeechSynthesisAdapter.Status) => {
        if (state.status.type === "ended") return;
        state.status = next;
        for (const callback of subscribers) callback();
      };
      queue.start(text, (reason) => setStatus({ type: "ended", reason }), voiceId ?? undefined);
      setStatus({ type: "running" });
      return {
        get status() {
          return state.status;
        },
        cancel: () => {
          // Only the reply being read stops the queue: a finished or replaced one has nothing of its own left to stop.
          if (state.status.type !== "ended") queue.stop();
        },
        subscribe: (callback) => {
          subscribers.add(callback);
          return () => {
            subscribers.delete(callback);
          };
        },
      };
    },
  };
}
