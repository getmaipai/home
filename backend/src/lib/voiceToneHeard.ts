// HUM-42: how a person's last line sounded, held in memory for one turn
// only. Nothing is written to disk and nothing is logged, so a whisper or
// a laugh leaves no trace once the conversation moves on.

import type { VoiceTone } from "@maipai/spec/gen/ts/voice-tone.js";
import type { StackClient } from "@/lib/stack/client";

/** One guess about an utterance: which cue was present and how sure the engine was. */
export type VoiceToneCue = VoiceTone["cues"][number];

const LIFE_MS = 60_000;
const MAX_CONVERSATIONS = 200;

type Entry = { cues: VoiceToneCue[]; at: number };

let entries = new Map<string, Entry>();

const WORDS: Record<VoiceToneCue["cue"], string> = {
  whisper: "whispered",
  laugh: "they laughed",
  raised_voice: "their voice was raised; stay calm and brief",
  crying: "they may be crying; be gentle",
  sigh: "they sighed",
};

/** Remember what the last heard line sounded like for this conversation. An empty note clears it. */
export function noteVoiceTone(conversationId: string, cues: VoiceToneCue[], now: number): void {
  if (cues.length === 0) {
    entries.delete(conversationId);
    return;
  }
  entries.delete(conversationId); // a fresh note moves to the newest end
  entries.set(conversationId, { cues, at: now });
  while (entries.size > MAX_CONVERSATIONS) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
}

/** The cues still alive for this conversation, or null once they have aged out. */
export function voiceToneFor(conversationId: string, now: number): VoiceToneCue[] | null {
  const entry = entries.get(conversationId);
  if (!entry) return null;
  if (now - entry.at > LIFE_MS) {
    entries.delete(conversationId);
    return null;
  }
  return entry.cues;
}

/** One line naming at most two cues, highest score first, for the model to match gently. */
export function voiceToneLine(cues: VoiceToneCue[]): string | null {
  if (cues.length === 0) return null;
  const top = [...cues].sort((a, b) => b.score - a.score).slice(0, 2);
  const parts = top.map((cue) => WORDS[cue.cue]);
  return `How their last line sounded (a guess from the sound): ${parts.join(", ")}. Match it gently. Do not mention that you noticed.`;
}

// HUM-44: one utterance, one turn. Each new clip opens a slot; the turn that
// follows closes it, so an answer that arrives after its turn has begun is
// dropped instead of riding into a later one.
const pending = new Map<string, symbol>();

/** Ask the engine how this clip sounded, without making anyone wait for it. */
export function listenForVoiceTone(key: string, clip: Float32Array, sampleRate: number, client: Pick<StackClient, "voiceTone">, deadlineMs = 300): Promise<void> {
  const slot = Symbol();
  pending.delete(key);
  pending.set(key, slot);
  while (pending.size > MAX_CONVERSATIONS) pending.delete(pending.keys().next().value as string);
  entries.delete(key);
  if (!client.voiceTone) return Promise.resolve();
  const pcm = Int16Array.from(clip, (sample) => Math.max(-32768, Math.min(32767, Math.round(sample * 32767))));
  return client.voiceTone(pcm, sampleRate, { signal: AbortSignal.timeout(deadlineMs) }).then(({ data }) => {
    if (pending.get(key) !== slot) return;
    const whispered = data.effort === "whisper" && !data.cues.some((cue) => cue.cue === "whisper");
    noteVoiceTone(key, whispered ? [...data.cues, { cue: "whisper", score: 1 }] : data.cues, Date.now());
  }).catch(() => {});
}

/** Hand the cues to the turn that is starting and forget them. A speculative run only looks. */
export function takeVoiceTone(key: string, now: number, keep = false): VoiceToneCue[] | null {
  const cues = voiceToneFor(key, now);
  if (!keep) {
    entries.delete(key);
    pending.delete(key);
  }
  return cues;
}

/** Drop every held note. Tests only. */
export function __resetVoiceToneForTests(): void {
  entries = new Map();
  pending.clear();
}