// PERCEPT-38 (docs/design/care-consent-2026-12-17.md): upright then lying and still asks "Are you okay?" once; no clear fine tells the carers. Rules I14 and I15: no consent step, an admin switch stays, and a picture lives in memory only.
export const STILL_MS = 60_000;
export const ANSWER_WAIT_MS = 120_000;

/** Reads a timing override from the environment at use time. Unset or invalid means the default, so production keeps its own pace. */
function limitMs(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The unbroken stretch of stillness before the hub asks "Are you okay?". */
export const stillMs = (): number => limitMs("MAIPAI_POSTURE_STILL_MS", STILL_MS);

/** How long the hub waits for an answer before telling the carers. */
export const answerWaitMs = (): number => limitMs("MAIPAI_POSTURE_ANSWER_WAIT_MS", ANSWER_WAIT_MS);

export interface PostureConfig {
  enabled: boolean;
  turnedOnByAdultAdmin: boolean;
  /** The people a tell goes to. */
  carers: string[];
  deviceMaySeeAndHear: boolean;
}

type Word = { kind: "ask"; text: string } | { kind: "tell"; to: string; text: string };

interface Episode {
  sawUpright: boolean;
  stillSince: number | null;
  asked: boolean;
  spokenAt: number | null;
  told: boolean;
}

const TELL_TEXT = "Someone has been lying still. Please check on them.";

const freshEpisode = (): Episode => ({ sawUpright: false, stillSince: null, asked: false, spokenAt: null, told: false });

export function createPostureCare(getConfig: () => PostureConfig) {
  let episode = freshEpisode();

  /** Both gates for this watch: the admin switch, and a device that may see and hear. */
  function gates(): { on: boolean; carers: string[] } {
    const config = getConfig();
    return { on: config.enabled && config.turnedOnByAdultAdmin && config.deviceMaySeeAndHear, carers: config.carers };
  }

  return {
    /** One look at one body. Returns the words to speak or send now, if any. */
    observe(posture: "upright" | "lying" | "unknown", still: boolean, now: number): Word[] {
      const { on, carers } = gates();
      if (!on || carers.length === 0) return [];
      const words: Word[] = [];
      if (posture === "upright") {
        episode = { ...freshEpisode(), sawUpright: true };
        return words;
      }
      if (posture !== "lying") return words;
      if (!episode.sawUpright) return words;
      // Moving while lying starts the clock again: only an unbroken stretch of stillness counts.
      if (!still) { episode.stillSince = null; return words; }
      episode.stillSince ??= now;
      if (now - episode.stillSince < stillMs()) return words;
      if (episode.asked) return words;
      episode.asked = true;
      words.push({ kind: "ask", text: "Are you okay?" });
      return words;
    },

    /** Called once the question was actually spoken, so the wait starts from the speech and not from the look. The first speech wins. */
    asked(now: number): void {
      episode.spokenAt ??= now;
    },

    /** A clear fine ends it; help tells the carers at once; an unclear answer waits for the tick. */
    answer(verdict: "fine" | "help" | "no" | "unclear", now: number): Word[] {
      const { carers } = gates();
      if (verdict === "fine") {
        // A clear fine means they are up again, so the next look starts from upright and the question stands answered.
        episode = { ...freshEpisode(), sawUpright: true, asked: true };
        return [];
      }
      const words: Word[] = [];
      if (verdict === "help") {
        if (!episode.asked || episode.told) return words;
        for (const to of carers) words.push({ kind: "tell", to, text: TELL_TEXT });
        episode.told = true;
        return words;
      }
      if (episode.spokenAt !== null && now - episode.spokenAt >= answerWaitMs() && !episode.told) {
        for (const to of carers) words.push({ kind: "tell", to, text: TELL_TEXT });
        episode.told = true;
      }
      return words;
    },

    /** Called on every care tick: once the wait ran out without a clear fine, the carers are told. */
    tick(now: number): Word[] {
      const { on, carers } = gates();
      const words: Word[] = [];
      if (!on || carers.length === 0 || episode.told || !episode.asked) return words;
      if (episode.spokenAt === null || now - episode.spokenAt < answerWaitMs()) return words;
      for (const to of carers) words.push({ kind: "tell", to, text: TELL_TEXT });
      episode.told = true;
      return words;
    },
  };
}