// COMP-18: the spoken sample on the final-approval preview of a made talking character. One fixed, localised line goes through the
// ordinary reply voice (SentenceSpeechScheduler, POST /api/tts), so the speech tap feeds the same cues the live chat uses.
import { i18n } from "@lingui/core";
import { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";

/** The line the preview speaks: fixed text, never taken from the person or the model. */
export const packSampleLine = (): string => i18n._({ id: "Hello, this is how I sound.", message: "Hello, this is how I sound." });

export type SampleHandle = { stop(): void };
export type SampleSpeaker = (line: string, voice: string | undefined, onEnd: () => void) => SampleHandle;

const scheduled: SampleSpeaker = (line, voice, onEnd) => {
  const scheduler = new SentenceSpeechScheduler();
  scheduler.onEnded = onEnd;
  scheduler.onError = onEnd;
  scheduler.enqueueSentence(line, voice ? { voice } : undefined);
  scheduler.finish();
  return { stop: () => scheduler.stop() };
};
let speaker: SampleSpeaker = scheduled;
export const speakPackSample: SampleSpeaker = (line, voice, onEnd) => speaker(line, voice, onEnd);
export function __setPackSampleSpeakerForTests(next: SampleSpeaker | null): void { speaker = next ?? scheduled; }

/** Whether a pack manifest has mouth shapes to move (a calm set, or the warp). Without them the preview offers no spoken sample. */
export const packHasMouthShapes = (manifest: { mouth?: { warp?: boolean; calm?: { dir: string } } } | null | undefined): boolean => !!manifest?.mouth && (!!manifest.mouth.calm || manifest.mouth.warp === true);
