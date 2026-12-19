// PERCEPT-26 (rules I5 and I8): answering a video question asked in chat. Library only, chat does not call it yet, and the caller supplies the
// age gates. A clip is split into changed frames and a sound track; at most MAX_FRAMES frames are spread across the clip and every picked frame's
// screen is sorted before anything is used. One private or unsure frame makes the whole clip private: no answer, no search, no sound. What Home
// remembers is checked next and answers straight away; otherwise the investigate loop runs over the words read and heard. An upload teaches
// nothing, so rememberThing and forgetThing are never called here. A fingerprint that fails skips memory and costs nothing else.

import { investigate } from "@/lib/perception/investigate";
import { lookAtScreen, screenEvidence, type ScreenDeps, type ScreenLook } from "@/lib/perception/privateScreen";
import { recallThing, type ThingFingerprint } from "@/lib/perception/thingMemory";

/** How many frames of one clip are ever looked at. */
export const MAX_FRAMES = 6;

export type VideoSplit = {
  frames: Uint8Array[];
  audio: Float32Array | null;
};

export type VideoDeps = {
  /** PERCEPT-62: the companion this chat belongs to; only what was taught to it is recalled. */
  companion: string | null;
  now(): number;
  split(video: Uint8Array): Promise<VideoSplit>;
  transcribe(audio: Float32Array): Promise<string>;
  fingerprint(picture: Uint8Array): Promise<ThingFingerprint>;
  screen: ScreenDeps;
  search(query: string): Promise<{ guess: string; confidence: number } | null>;
  maySearch(): boolean;
  mayName(name: string): boolean;
};

export type VideoAnswer = {
  answer: string | null;
  sure: boolean;
  private: boolean;
  withheld: boolean;
  problem?: string;
};

/** The name of a remembered thing: the brand in front when there is one, the kind alone when there is not. */
function nameOf(thing: { kind: string; brand: string | null }): string {
  return thing.brand && thing.brand.length > 0 ? `${thing.brand} ${thing.kind}` : thing.kind;
}

/** At most `max` frames taken evenly across the clip, so the start, the middle and the end all get looked at. */
function pickFrames(frames: Uint8Array[], max: number): Uint8Array[] {
  if (frames.length <= max) return [...frames];
  const picked: Uint8Array[] = [];
  for (let i = 0; i < max; i += 1) {
    picked.push(frames[Math.floor((i * frames.length) / max)]!);
  }
  return picked;
}

/** Answers what a video shows: a remembered thing when one matches, otherwise whatever the loop finds out of the frames and the sound. */
export async function answerVideo(video: Uint8Array, deps: VideoDeps): Promise<VideoAnswer> {
  let split: VideoSplit;
  try {
    split = await deps.split(video);
  } catch {
    return {
      answer: null,
      sure: false,
      private: false,
      withheld: false,
      problem: "That file could not be split into frames. Send a shorter clip, or one still picture from it, and ask again.",
    };
  }

  const picked = pickFrames(split.frames, MAX_FRAMES);
  if (picked.length === 0) {
    return {
      answer: null,
      sure: false,
      private: false,
      withheld: false,
      problem: "That clip had no frames to look at. Send a clip that shows something, and ask again.",
    };
  }

  // Every picked frame is sorted before any of its words are used.
  const looks: ScreenLook[] = [];
  for (const frame of picked) {
    looks.push(await lookAtScreen(frame, deps.screen));
  }

  const privateClip = looks.some((look) => look.screen !== "media");
  if (privateClip) {
    return { answer: null, sure: false, private: true, withheld: true };
  }

  let fingerprint: ThingFingerprint | null = null;
  try {
    fingerprint = await deps.fingerprint(picked[0]!);
  } catch {
    fingerprint = null;
  }

  const remembered = fingerprint ? recallThing(deps.companion, fingerprint.embedding, fingerprint.model_id, fingerprint.model_sha256) : null;

  if (remembered) {
    const name = nameOf(remembered);
    if (!deps.mayName(name)) {
      return { answer: null, sure: false, private: false, withheld: true };
    }
    return { answer: name, sure: true, private: false, withheld: false };
  }

  let heard: string | null = null;
  if (split.audio) {
    try {
      const said = await deps.transcribe(split.audio);
      heard = typeof said === "string" && said.trim().length > 0 ? said.trim() : null;
    } catch {
      heard = null;
    }
  }

  const looked = await investigate({
    now: deps.now,
    maySearch: deps.maySearch,
    mayName: deps.mayName,
    search: deps.search,
    checks: [
      {
        name: "screen",
        cost: 1,
        async run() {
          return { evidence: looks.flatMap((look) => screenEvidence(look)) };
        },
      },
      {
        name: "sound",
        cost: 1,
        async run() {
          return { evidence: heard === null ? [] : [{ kind: "heard_title" as const, text: heard }] };
        },
      },
    ],
  });

  return {
    answer: looked.answer,
    sure: looked.sure,
    private: false,
    withheld: looked.withheld,
  };
}