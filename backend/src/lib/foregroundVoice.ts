// A voice in front of a voice that never stops. With a television talking, the voice detector hears speech without a break, so a person's
// request had no end: it was merged into the television's sentence or cut at the line limit (spoken replay, 2027-01-02). This keeps the level
// of the speech that is going on (the background) and notices a voice clearly above it (the foreground). Once a foreground voice has been
// heard in a line, sound that is back at the background level counts as silence, so the line ends when the person stops, and the line's own
// audio is that voice's, from its start to its stop.
//
// Two ways to know the background. (1) Speech was going on just before the voice: at least two of the last four seconds. A quiet room has
// none, so nothing changes there, and a person's own earlier line is too old to count. (2) Right after a wake there is no history (the
// session opens because of the wake and the request comes at once): for a short while the line's own loudest level stands in, and sound that
// falls to half of it while still "speech" is taken as the background.
//
// Levels only: no words, no direction, and nothing is kept after the line but the background level.

/** Speech counts as going on when at least this much of the last ONGOING_WINDOW_S was speech. */
const ONGOING_MIN_S = 2;
const ONGOING_WINDOW_S = 4;
/** The background is the middle level of the speech heard in the last this many seconds that was not a foreground voice. */
const BACKGROUND_WINDOW_S = 10;
/** A voice this many times the background level (about 4.5 dB), held for FOREGROUND_HOLD_S, is a foreground voice. */
const FOREGROUND_ON = 1.7;
const FOREGROUND_HOLD_S = 0.3;
/** After a foreground voice, sound under this many times the background level is the background again. */
const FOREGROUND_OFF = 1.3;
/** The level follows the sound over about this long, so single syllables do not count; the fast level marks where the voice really stopped. */
const LEVEL_S = 0.2;
const FAST_LEVEL_S = 0.05;
const MEDIAN_EVERY_S = 0.2;
/** After a wake: how long the line's own loudest level may stand in for a background, how much speech it needs first, and the share of it
 * under which sound is the background. */
export const WAKE_LISTEN_S = 12;
const PEAK_MIN_S = 0.4;
const PEAK_OFF = 0.5;
const PEAK_STRONG = 0.65;
/** Speech that never stops is a television or a room talking, not one person's line: this much speech in the last BACKGROUND_WINDOW_S with no
 * foreground voice in it. Its level is then remembered for BABBLE_MEMORY_S, through the robot's own answers (when the microphone is silent). */
const BABBLE_MIN_S = 7;
const BABBLE_MEMORY_S = 30;
/** After a woken line ended because the sound fell under half its loudest level: when that lower sound goes on as speech for most of the next
 * second, it was a television under the person, and its level is the background. A person who only trailed off has stopped by then. */
const SEED_CHECK_S = 1;
const SEED_MIN_S = 0.7;
const SEED_LOW_MIN_S = 0.5;
/** The wake word was said about this long before the robot was sure of it. */
const WAKE_LEAD_S = 1.5;
/** When the person went on speaking after the wake in the same line (this much sound after it), the line is the request: its words start at
 * the wake, and the call before it is left out. Decoded with a television under it the call pulled the television's sentence into the request
 * (spoken replay, 2027-01-02, 7 dB). A line that ends with nothing said after the wake is the call and keeps its lead, so it is read as the call. */
const REQUEST_AFTER_WAKE_S = 0.5;

export class ForegroundVoice {
  private clock = 0;
  private power = 0;
  private fastPower = 0;
  private levels: Array<{ level: number; samples: number; at: number }> = [];
  private background = 0;
  private sinceMedian = 0;
  private above = 0;
  /** In the first line after a wake, with no background: the sound is now under half the line's loudest level. Not kept when the voice comes back. */
  private underPeak = false;
  private start: number | null = null;
  private strongEnd: number | null = null;
  private wakeUntil = -1;
  private peak = 0;
  private peakSamples = 0;
  private againstBackground = false;
  private wakeMark = 0;
  /** Where in the line the wake came, and how much sound the line has had since. */
  private wakeAtLine = 0;
  private wokeInLine = false;
  private afterWake = 0;
  /** When the background was last known to be speech that never stops (audio clock), or -1. */
  private babbleAt = -1;
  private seed: { level: number; cap: number; until: number; voiced: number } | null = null;
  private lowPower = 0;
  private lowSamples = 0;
  /** A background was known while this line was heard. */
  private lineKnown = false;

  constructor(private readonly sampleRate: number) {}

  /** A person just woke the robot: what they say next may come with no background learned yet. `lineSamples` is how much of a line was
   * already kept when the wake came (0 when none is open): that sound was there before the person called, so with no background known the
   * line's level is measured from here, and its words start shortly before here (the call itself came just before the wake was sure). */
  wake(lineSamples = 0): void {
    this.wakeUntil = this.clock + WAKE_LISTEN_S * this.sampleRate;
    this.peak = 0; this.peakSamples = 0; this.underPeak = false;
    this.wakeMark = Math.max(0, lineSamples - WAKE_LEAD_S * this.sampleRate);
    this.wakeAtLine = lineSamples; this.afterWake = 0; this.wokeInLine = lineSamples > 0;
  }

  private remembered(): boolean {
    return this.background > 0 && this.babbleAt >= 0 && this.clock - this.babbleAt <= BABBLE_MEMORY_S * this.sampleRate;
  }

  private ongoing(): boolean {
    if (this.background <= 0) return false;
    const since = this.clock - ONGOING_WINDOW_S * this.sampleRate;
    let speech = 0;
    for (const one of this.levels) if (one.at >= since) speech += one.samples;
    return speech >= ONGOING_MIN_S * this.sampleRate;
  }

  /** One frame. `voiced` is the voice detector's answer; `lineSamples` is how much of the current line was kept before this frame (0 when no
   * line is open). True when the frame should count as silence: a foreground voice was heard in this line and the sound is back at the background. */
  frame(rms: number, samples: number, voiced: boolean, lineSamples: number): boolean {
    this.clock += samples;
    this.power += (1 - Math.exp(-samples / (LEVEL_S * this.sampleRate))) * (rms * rms - this.power);
    this.fastPower += (1 - Math.exp(-samples / (FAST_LEVEL_S * this.sampleRate))) * (rms * rms - this.fastPower);
    const level = Math.sqrt(this.power);
    const fast = Math.sqrt(this.fastPower);
    const oldest = this.clock - BACKGROUND_WINDOW_S * this.sampleRate;
    while (this.levels.length > 0 && this.levels[0]!.at < oldest) this.levels.shift();
    if (this.seed) {
      if (voiced && level < this.seed.cap) this.seed.voiced += samples;
      if (this.clock >= this.seed.until) {
        if (this.seed.voiced >= SEED_MIN_S * this.sampleRate) { this.background = this.seed.level; this.babbleAt = this.clock; }
        this.seed = null;
      }
    }
    if (!voiced) { this.above = 0; return false; }
    // Once a voice was found against a background in this line, that background stands until the line ends (the voice itself is not background).
    if (this.wokeInLine) this.afterWake += samples;
    // Whether this line is heard against a remembered background is settled as it begins: what is learned during a line (a person who talks
    // for a long time) never marks that same line.
    if (lineSamples === 0) this.lineKnown = this.remembered();
    const ready = this.againstBackground || this.ongoing() || this.remembered();
    if (ready) {
      if (this.underPeak) { this.underPeak = false; this.strongEnd = null; } // a background is known now: it decides, not the line's own level
      if (fast >= this.background * FOREGROUND_ON && (this.againstBackground || this.above > 0)) this.strongEnd = lineSamples + samples;
      if (level >= this.background * FOREGROUND_ON) {
        this.above += samples;
        if (!this.againstBackground && this.above >= FOREGROUND_HOLD_S * this.sampleRate) {
          this.againstBackground = true;
          // The voice began before it was sure: back by the time it was held and the time the level took to rise.
          this.start = Math.max(0, lineSamples + samples - this.above - LEVEL_S * this.sampleRate);
          this.strongEnd = lineSamples + samples;
        }
        return false;
      }
      this.above = 0;
      if (this.againstBackground) return level < this.background * FOREGROUND_OFF;
    } else if (this.clock <= this.wakeUntil) {
      // No background yet, just after a wake: the line's own loudest level stands in for one.
      this.peakSamples += samples;
      if (level > this.peak) this.peak = level;
      if (this.peakSamples >= PEAK_MIN_S * this.sampleRate) {
        if (fast >= this.peak * PEAK_STRONG) this.strongEnd = lineSamples + samples;
        this.underPeak = level < this.peak * PEAK_OFF; // true again only while it stays low: a dip that ends is the same voice going on
        if (this.underPeak) { this.lowPower += level * level * samples; this.lowSamples += samples; } else { this.lowPower = 0; this.lowSamples = 0; }
        return this.underPeak;
      }
      return false;
    }
    this.levels.push({ level, samples, at: this.clock });
    this.sinceMedian += samples;
    if (this.sinceMedian >= MEDIAN_EVERY_S * this.sampleRate || this.background === 0) {
      this.sinceMedian = 0;
      const sorted = this.levels.map((one) => one.level).sort((a, b) => a - b);
      this.background = sorted[Math.floor(sorted.length / 2)] ?? 0;
      let speech = 0;
      for (const one of this.levels) speech += one.samples;
      if (speech >= BABBLE_MIN_S * this.sampleRate) this.babbleAt = this.clock;
    }
    return false;
  }

  /** Where the foreground voice began in the current line, in samples of the line, or null when the line had none. */
  startInLine(): number | null {
    // A wake in the middle of a line: whatever the line held before the call was not said to the robot, whichever way the voice is found.
    const mark = this.wokeInLine && this.afterWake >= REQUEST_AFTER_WAKE_S * this.sampleRate ? this.wakeAtLine : this.wakeMark;
    if (this.againstBackground) return Math.max(this.start ?? 0, mark);
    return this.underPeak || mark > 0 ? mark : null;
  }

  /** The line's words start at a wake (the person went on speaking after it): that point is exact, so nothing before it is kept, however
   * short the line was when the wake came. */
  startAtWake(): boolean {
    if (!this.wokeInLine || this.afterWake < REQUEST_AFTER_WAKE_S * this.sampleRate) return false;
    return !this.againstBackground || (this.start ?? 0) <= this.wakeAtLine;
  }

  /** Which rule chose where the line's words start: for the [stt-span] log line. */
  startRule(): string {
    const wake = this.wokeInLine ? (this.afterWake >= REQUEST_AFTER_WAKE_S * this.sampleRate ? "+wake_at" : "+wake_lead") : "";
    return (this.againstBackground ? "background" : this.underPeak ? "peak" : this.wokeInLine ? "wake_only" : "none") + wake + (this.lineKnown ? "+known" : "");
  }

  /** Where the foreground voice was last clearly heard in the current line, in samples of the line, or null when the line had none. */
  endInLine(): number | null { return this.againstBackground || this.underPeak ? this.strongEnd : null; }

  /** The line now ending held only speech at the background's level: a background was known while it was heard, no voice rose above it, and
   * it is not the line a person woke the robot for. Read it before lineEnded(). In a quiet room no background is known, so this is false. */
  backgroundOnly(): boolean {
    return this.lineKnown && !this.againstBackground && !this.underPeak && !this.wokeInLine && this.clock > this.wakeUntil;
  }

  /** The line ended (or was dropped): the next line starts with no foreground voice. The background level is kept. */
  lineEnded(): void {
    if (this.underPeak && this.lowSamples >= SEED_LOW_MIN_S * this.sampleRate) {
      this.seed = { level: Math.sqrt(this.lowPower / this.lowSamples), cap: this.peak * PEAK_OFF, until: this.clock + SEED_CHECK_S * this.sampleRate, voiced: 0 };
    }
    this.lowPower = 0; this.lowSamples = 0; this.lineKnown = false;
    // The line the person said after the wake is over: from here on the sound teaches the background as usual.
    if (this.peakSamples >= PEAK_MIN_S * this.sampleRate) this.wakeUntil = -1;
    this.underPeak = false; this.start = null; this.wakeMark = 0; this.wakeAtLine = 0; this.afterWake = 0; this.wokeInLine = false; this.strongEnd = null; this.above = 0; this.peak = 0; this.peakSamples = 0; this.againstBackground = false;
  }
}
