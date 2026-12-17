// PERCEPT-47: library only, nothing calls it yet. A few seconds of camera frames held in memory for one household. Frames live only in this
// instance: no database, no disk, no network, no logging and no route. When a frame leaves the window (aged out, checked, stopped or the judge
// failed) its bytes are overwritten with zeros so nothing is left behind once the answer returns.

/** How long a frame stays in the window before it falls out. */
export const WINDOW_MS = 4_000;

type Entry = { at: number; frame: Uint8Array };

export type ActionWindowDeps = {
  /** Look at the frames currently held and name an action, or null when there is nothing to say. May throw. */
  judge(frames: Uint8Array[]): Promise<string | null>;
};

export type ActionWindowSay = { say: "Check this."; action: string };

/** Drop every entry, wiping its bytes first. */
function wipe(entries: Entry[]): void {
  for (const entry of entries) entry.frame.fill(0);
  entries.length = 0;
}

/** A window of recent frames plus the count of consecutive agreeing checks. */
export function createActionWindow(deps: ActionWindowDeps) {
  const held: Entry[] = [];
  let agreeWith: string | null = null;
  let agrees = 0;
  // Bumped by stop(), so an answer that arrives after a stop is thrown away.
  let generation = 0;

  /** Drop entries older than now minus WINDOW_MS, wiping their bytes. */
  function dropOld(now: number): void {
    while (held.length > 0 && now - held[0]!.at >= WINDOW_MS) held.shift()!.frame.fill(0);
  }

  return {
    /** Keep one frame until it ages out of the window. */
    add(frame: Uint8Array, at: number): void {
      dropOld(at);
      held.push({ at, frame });
    },

    /** Judge everything still held. Says "Check this." only when two checks in a row name the same action, then the count restarts. */
    async check(now: number): Promise<ActionWindowSay | null> {
      dropOld(now);
      // Taken out of the window before the judge runs: frames added meanwhile belong to the next window.
      const taken = held.splice(0, held.length);
      const started = generation;
      let action: string | null = null;
      try {
        action = await deps.judge(taken.map((entry) => entry.frame));
      } catch {
        action = null;
      } finally {
        // The frames leave with the answer: they are wiped here whether or not anyone speaks.
        wipe(taken);
      }
      if (generation !== started) return null;
      agrees = action === null ? 0 : agreeWith === action ? agrees + 1 : 1;
      agreeWith = action;
      if (action === null || agrees < 2) return null;
      agreeWith = null;
      agrees = 0;
      return { say: "Check this.", action };
    },

    /** How many frames are still held. */
    held(): number {
      return held.length;
    },

    /** Drop everything, wiping each frame. */
    stop(): void {
      generation += 1;
      agreeWith = null;
      agrees = 0;
      wipe(held);
    },
  };
}