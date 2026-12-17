// PERCEPT-38 (docs/design/care-consent-2026-12-17.md): upright then lying and still asks "Are you okay?" once; no answer tells the named carer.
// Library only, nothing calls it yet. Quiet hours hold the notice and are the caller's job, not a safety or medical device.

/** How long the person must be lying and still before the question is asked. */
export const STILL_MS = 60_000;

/** How long after the question was spoken before a carer is told nobody answered. */
export const ANSWER_WAIT_MS = 120_000;

/** What the caller hands in on every call: the gates and who this watch is about. */
export interface PostureConfig {
  enabled: boolean;
  turnedOnByAdultAdmin: boolean;
  personId: string | null;
  consent: { byThemselvesOrGuardian: boolean; withdrawn: boolean; carers: string[] };
  adultCarers: string[];
  deviceMaySeeAndHear: boolean;
}

type Word = { kind: "ask"; text: string } | { kind: "tell"; to: string; text: string };

interface Episode {
  /** True once upright has been seen since the last episode ended. */
  sawUpright: boolean;
  /** When lying and still started, or null while upright or moving. */
  stillSince: number | null;
  /** True once this episode has asked, so it never asks twice. */
  asked: boolean;
  /** When the question was spoken through asked(), or null until then. This is when the wait starts. */
  spokenAt: number | null;
  /** True once this episode has told someone. */
  told: boolean;
}

const freshEpisode = (): Episode => ({ sawUpright: false, stillSince: null, asked: false, spokenAt: null, told: false });

/** Build the posture care maker. Each instance keeps its own episode state, so two instances never share one. */
export function createPostureCare(getConfig: () => PostureConfig) {
  let episode = freshEpisode();

  /** Every gate rechecked on each call. If any fails, everything waiting is dropped. */
  function gates(): { config: PostureConfig; carers: string[] } | null {
    const config = getConfig();
    if (!config.enabled || !config.turnedOnByAdultAdmin || !config.personId || !config.deviceMaySeeAndHear) return null;
    if (!config.consent.byThemselvesOrGuardian || config.consent.withdrawn) return null;
    const carers = config.consent.carers.filter((c) => config.adultCarers.includes(c));
    if (carers.length === 0) return null;
    return { config, carers };
  }

  return {
    /** Upright arms the next episode. Lying and still for STILL_MS after an upright asks once. */
    observe(posture: "upright" | "lying" | "unknown", still: boolean, now: number): Word[] {
      const g = gates();
      if (!g) {
        episode = freshEpisode();
        return [];
      }

      if (posture === "upright") {
        // A fresh upright ends whatever waited and arms the next episode.
        episode = { ...freshEpisode(), sawUpright: true };
        return [];
      }

      if (posture !== "lying" || !episode.sawUpright) {
        // Lying without an upright before it, or unknown, holds the episode where it is.
        return [];
      }

      if (!still) {
        episode.stillSince = null;
        return [];
      }

      if (episode.stillSince === null) episode.stillSince = now;
      if (episode.asked || now - episode.stillSince < STILL_MS) return [];

      episode.asked = true;
      return [{ kind: "ask", text: "Are you okay?" }];
    },

    /** Note that the question was spoken at this moment. The unanswered wait starts here, not at the ask. */
    asked(now: number): void {
      const g = gates();
      if (!g) {
        episode = freshEpisode();
        return;
      }
      // Only a question that was raised and not yet spoken starts a wait, so nothing can be told without one.
      if (episode.asked && episode.spokenAt === null) episode.spokenAt = now;
    },

    /** Take one answer. A clear fine from the watched person ends the episode; help or no tells the carers at once. */
    answer(personId: string, verdict: "fine" | "help" | "no" | "unclear", now: number): Word[] {
      const g = gates();
      if (!g) {
        episode = freshEpisode();
        return [];
      }
      // With no question waiting, or once told, an ordinary "no" in the room means nothing here.
      if (personId !== g.config.personId || !episode.asked || episode.told) return [];

      if (verdict === "unclear") return [];

      if (verdict === "fine") {
        // End of the episode: a new one needs upright again.
        episode = freshEpisode();
        return [];
      }

      // help or no: tell every adult carer at once, then close the episode.
      const tells = g.carers.map((to) => ({ kind: "tell" as const, to, text: "Someone may need help." }));
      episode = freshEpisode();
      return tells;
    },

    /** After ANSWER_WAIT_MS since the question was spoken, tell the carers once per episode. */
    tick(now: number): Word[] {
      const g = gates();
      if (!g) {
        episode = freshEpisode();
        return [];
      }
      // Nothing waits until asked() ran, so a question that observe() raised stays quiet here.
      if (episode.spokenAt === null || episode.told || now - episode.spokenAt < ANSWER_WAIT_MS) return [];

      episode.told = true;
      return g.carers.map((to) => ({ kind: "tell" as const, to, text: "Someone may need help." }));
    },
  };
}
