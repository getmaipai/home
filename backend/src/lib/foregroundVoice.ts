// A voice in front of a voice that never stops. With a television talking, the voice detector hears speech without a break, so a person's
// request had no end: it was merged into the television's sentence or cut at the line limit (spoken replay, 2027-01-02). This keeps the level
// of the speech that has been going on (the background) and notices a voice clearly above it (the foreground). Once a foreground voice has
// been heard in a line, sound that is back at the background level counts as silence, so the line ends when the person stops, and the line's
// own audio starts where that voice started. In a quiet room there is no background speech, so nothing changes. Levels only: no words, no
// direction, and nothing is kept after the line.

/** How much speech must have been heard before it counts as a background to stand out from. */
const BACKGROUND_MIN_S = 2;
/** The background is the middle level of the last this many seconds of speech that was not a foreground voice. */
const BACKGROUND_WINDOW_S = 8;
/** A voice this many times the background level (about 4.5 dB), held for FOREGROUND_HOLD_S, is a foreground voice. */
const FOREGROUND_ON = 1.7;
const FOREGROUND_HOLD_S = 0.3;
/** After a foreground voice, sound under this many times the background level is the background again. */
const FOREGROUND_OFF = 1.3;
/** The level follows the sound over about this long, so single syllables do not count. */
const LEVEL_S = 0.2;
const MEDIAN_EVERY_S = 0.2;

export class ForegroundVoice {
  private power = 0;
  private levels: Array<{ level: number; samples: number }> = [];
  private windowSamples = 0;
  private background = 0;
  private sinceMedian = 0;
  private above = 0;
  private heardInLine = false;
  private start: number | null = null;

  constructor(private readonly sampleRate: number) {}

  /** One frame. `voiced` is the voice detector's answer; `lineSamples` is how much of the current line was kept before this frame (0 when no
   * line is open). True when the frame should count as silence: a foreground voice was heard in this line and the sound is back at the background. */
  frame(rms: number, samples: number, voiced: boolean, lineSamples: number): boolean {
    this.power += (1 - Math.exp(-samples / (LEVEL_S * this.sampleRate))) * (rms * rms - this.power);
    const level = Math.sqrt(this.power);
    if (!voiced) { this.above = 0; return false; }
    const ready = this.windowSamples >= BACKGROUND_MIN_S * this.sampleRate && this.background > 0;
    if (ready && level >= this.background * FOREGROUND_ON) {
      this.above += samples;
      if (!this.heardInLine && this.above >= FOREGROUND_HOLD_S * this.sampleRate) {
        this.heardInLine = true;
        // The voice began before it was sure: back by the time it was held and the time the level took to rise.
        this.start = Math.max(0, lineSamples + samples - this.above - LEVEL_S * this.sampleRate);
      }
      return false;
    }
    this.above = 0;
    if (this.heardInLine) return ready && level < this.background * FOREGROUND_OFF;
    this.levels.push({ level, samples });
    this.windowSamples += samples;
    while (this.windowSamples > BACKGROUND_WINDOW_S * this.sampleRate && this.levels.length > 1) this.windowSamples -= this.levels.shift()!.samples;
    this.sinceMedian += samples;
    if (this.sinceMedian >= MEDIAN_EVERY_S * this.sampleRate || this.background === 0) {
      this.sinceMedian = 0;
      const sorted = this.levels.map((one) => one.level).sort((a, b) => a - b);
      this.background = sorted[Math.floor(sorted.length / 2)] ?? 0;
    }
    return false;
  }

  /** Where the foreground voice began in the current line, in samples of the line, or null when the line had none. */
  startInLine(): number | null { return this.heardInLine ? this.start : null; }

  /** The line ended (or was dropped): the next line starts with no foreground voice. The background level is kept. */
  lineEnded(): void { this.heardInLine = false; this.start = null; this.above = 0; }
}
