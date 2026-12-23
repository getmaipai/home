// DETAIL-02/04, RING-01: builds the one TurnShape for a spoken turn from typed facts (the scope of the question, the scene digest, the
// ring of recent replies, the earlier shapes). Home's side of the shared pieces: responseShape, sceneDigest and phrasingRing are pure
// and move to commons with their fixtures; this file only reads Home's turn state. No model call, about 1 ms plus one small query.
import { answerScopeFor } from "@/lib/answerScope";
import { avoidNote, ringFor } from "@/lib/phrasingRing";
import { recordShape, rollFor, shapeFor, shapeHistory, type TurnShape } from "@/lib/responseShape";
import { digestFor, markMentioned, pickOneFact } from "@/lib/sceneDigest";
import { robotVisionMode, sceneFor } from "@/lib/robotVision";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";

export interface TurnShapeInput {
  turnId: string;
  utterance: string;
  personId: string;
  companionId: string | null;
  deviceId: string | null;
  spoken: boolean;
  /** Replies of this person are read for the ring only on turns that start with a person (not a background task). */
  personal: boolean;
  signal: TurnSignal;
  engagement: "brief" | "balanced" | "curious";
  /** A remembered thing a callback could tie to. */
  hasThread: boolean;
  /** Companion pet names or catchphrases, when its voice card has them. */
  signature?: readonly string[];
  now?: number;
}

export function buildTurnShape(input: TurnShapeInput): TurnShape | null {
  if (!input.spoken || !input.personal) return null;
  const now = input.now ?? Date.now();
  const words = input.utterance.trim().split(/\s+/).filter(Boolean).length;
  const camera = !!input.deviceId && robotVisionMode(input.deviceId) !== "none";
  const scope = answerScopeFor(input.utterance);
  const scene = camera ? sceneFor(input.deviceId!, now) : null;
  const viewer = `${input.personId}|${input.companionId ?? ""}`;
  let fact: { id: string; phrase: string } | null = null;
  if (scene?.look && input.deviceId) {
    const newest = Math.max(scene.at, ...scene.look.objects.map((object) => object.lastSeen));
    const picked = pickOneFact(digestFor(input.deviceId, viewer, scene.look.objects.filter((object) => object.lastSeen >= newest), now));
    fact = picked ? { id: picked.id, phrase: picked.phrase } : null;
  }
  const emotion = input.signal.expressed_emotion;
  const history = shapeHistory(input.personId, input.companionId);
  const shape = shapeFor({
    camera, scope, askerWords: words, act: input.signal.primary_act,
    heavy: emotion === "sadness" || emotion === "fear" || emotion === "anger" || input.signal.emotion_intensity === "high",
    marked: emotion !== "neutral", engagement: input.engagement, fact, hasThread: input.hasThread,
    lookAgeS: scene ? Math.max(0, Math.round((now - scene.at) / 1000)) : null,
    roll: rollFor(input.turnId || input.utterance), history, topic: `${scope}:${camera ? "sight" : "talk"}`,
  });
  recordShape(input.personId, input.companionId, `${scope}:${camera ? "sight" : "talk"}`, shape);
  if (shape.fact && input.deviceId) markMentioned(input.deviceId, viewer, shape.fact.id);
  return { shape, avoid: avoidNote(ringFor(input.personId, input.companionId, input.turnId, input.signature ?? [])) };
}
