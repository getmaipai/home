import { createReadAloudQueue, type SentencePlayback, type SentencePlayer } from "@/lib/readAloudQueue";
import { api } from "@/lib/api";
import { normalizeForSpeech } from "@maipai/spec/voice/ts/normalizeForSpeech.js";
import { audioSession } from "@/shell/audioSession";

/** One sentence: fetch WAV bytes, play them through an HTMLAudioElement, settle when it ends. */
function playSentence(sentence: string, signal: AbortSignal, voice?: string): SentencePlayback {
  let audio: HTMLAudioElement | null = null;
  let objectUrl: string | null = null;
  /** A pause that arrived before the blob did: hold the start until resume(). */
  let heldPaused = false;
  let settleDone: () => void = () => {};
  let failDone: (error: Error) => void = () => {};

  const done = new Promise<void>((resolve, reject) => {
    settleDone = resolve;
    failDone = reject;
  });

  const handle = audioSession.registerVoice({ pause, resume });

  function pause(): void {
    if (!audio) {
      heldPaused = true;
      return;
    }
    audio.pause();
  }

  function resume(): void {
    heldPaused = false;
    if (!audio) return;
    void audio.play().catch(() => {});
  }

  handle.requestFocus();

  const dropUrl = () => {
    if (!objectUrl) return;
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };

  const finishOk = () => {
    dropUrl();
    handle.release();
    settleDone();
  };

  const finishBad = (error: Error) => {
    dropUrl();
    handle.release();
    failDone(error);
  };

  void (async () => {
    try {
      const response = await api.streamSpeech(normalizeForSpeech(sentence), signal, undefined, voice);
      const blob = await response.blob();
      objectUrl = URL.createObjectURL(blob);
      audio = new Audio(objectUrl);
      audio.playbackRate = audioSession.speedFor("spoken_reply");
      audio.addEventListener("ended", () => finishOk(), { once: true });
      audio.addEventListener(
        "error",
        () => finishBad(new Error(`The sentence "${sentence}" failed to play. Press play again to retry.`)),
        { once: true },
      );
      if (heldPaused) audio.pause();
      else await audio.play();
    } catch (error) {
      finishBad(error instanceof Error ? error : new Error(String(error)));
    }
  })();

  signal.addEventListener(
    "abort",
    () => {
      if (audio) audio.pause();
      finishBad(new Error(`Reading stopped at "${sentence}".`));
    },
    { once: true },
  );

  return { done, pause, resume };
}

export const sentencePlayer: SentencePlayer = { play: playSentence };

export const readAloudQueue = createReadAloudQueue(sentencePlayer);
