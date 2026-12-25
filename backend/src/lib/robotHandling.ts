// Lines a robot says while it is handled: just picked up, still being carried, tilted or shaken, and just put down. Home writes them
// fresh into a rotating pool the robot keeps on board, and makes one live when that is fast enough. This module never imports
// robotClips.ts (that would close an import cycle); the shared child floor lives in robotLineFloor.ts.
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { complete } from "@/lib/llm";
import { synthesizeRecordedSpeech } from "@/lib/tts";
import { composePersonaPrompt, resolvePersona } from "@/lib/persona";
import { robotCompanionOf } from "@/lib/robotCompanion";
import { clipTextPassesFloor } from "@/lib/robotLineFloor";
import { makeDir } from "@/lib/classFolders";
import { topicBlockFor, withTopicBlock } from "@/lib/topicPrompt";
import { maySayUnheard } from "@/lib/robotReplyExpected";
import { clearPlacement } from "@/lib/robotPlacement";

export const HANDLING_EVENTS = ["carry", "held", "tipped", "down"] as const;
export type HandlingEvent = (typeof HANDLING_EVENTS)[number];

export interface PoolClip { id: string; class: "handling"; text: string }

const POOL_SIZE = 10;
const DAY_MS = 24 * 3_600_000;
const RATE_GAP_MS = 8_000;
const RECENT_LIMIT = 50;
const ROOT = join(dataDir, "robot-clips");

/** A handled robot is usually not listening, so a line must not ask anything: nobody would hear the answer (REPLY-EXPECTED-01). */
const sayable = (text: string): boolean => maySayUnheard(text) && clipTextPassesFloor(text);

/** PLACEMENT-01: a robot does not know what it was put on, or what it can see from there, unless it measured it. */
const NO_PLACE_CLAIM = "It does not know what kind of surface it is on, how high up it is, or what it can see from there: say nothing about the floor, a table, the height or anything in view.";

/** The hand-written lines a robot falls back to when no model has written a pool yet. */
const FALLBACK: Record<HandlingEvent, readonly string[]> = {
  carry: [
    "Oh, hello. Up we go.",
    "Careful hands, I like it here.",
    "Being carried again. Nice.",
    "Hello there. Off we go.",
    "Up I go. Thank you for the lift.",
    "A lift with no buttons. Clever.",
    "Gently does it. I am off to explore.",
    "Picked up. Ready when you are.",
    "Here we go. Hold on tight.",
    "New view, same little robot.",
  ],
  held: [
    "Still up here with you.",
    "I am happy to stay right here.",
    "No rush. I am not going anywhere.",
    "Comfortable up here, thank you.",
    "The walk is nice. Keep going.",
    "A quiet carry. I approve.",
    "I will wait patiently in your hands.",
    "This is a good spot to watch things.",
    "Steady as a rock in here.",
    "Carried, not lost. All good.",
  ],
  tipped: [
    "Whoa, that way up.",
    "Careful with the tilt.",
    "My head nearly touched the ceiling.",
    "Slow turns, please.",
    "Upside down for a moment there.",
    "That was a wobbly one.",
    "Level me out when you can.",
    "Tilting makes my thoughts jumble.",
    "Gentle angle, gentle robot.",
    "Steady now, I am watching the world spin.",
  ],
  // PLACEMENT-01: none of these says what the robot stands on or what it can see; it does not know when it is put down.
  down: [
    "Down we go. Thank you.",
    "Landed safely.",
    "Set down gently. Thank you.",
    "Thanks for the ride over here.",
    "Placed down nicely. No bumps.",
    "Here is a good place to be.",
    "Steady again. That was a nice trip.",
    "And we have arrived.",
    "Settled. Thank you for carrying me.",
    "That was a smooth landing.",
  ],
};

interface PoolFile { made_at: number; companion_id: string; lines: Record<HandlingEvent, string[]> }

const recentLines = new Map<string, { texts: string[]; at: number | null }>();
const inFlight = new Set<string>();

function poolPath(deviceId: string): string { return join(ROOT, deviceId, "pool.json"); }

function emptyLines(): Record<HandlingEvent, string[]> {
  return { carry: [], held: [], tipped: [], down: [] };
}

function readPool(deviceId: string): PoolFile | null {
  try {
    const raw = JSON.parse(readFileSync(poolPath(deviceId), "utf8")) as Partial<PoolFile>;
    if (typeof raw.made_at !== "number" || typeof raw.companion_id !== "string") return null;
    const lines = emptyLines();
    for (const event of HANDLING_EVENTS) {
      const stored = raw.lines?.[event];
      if (Array.isArray(stored)) lines[event] = stored.filter((text): text is string => typeof text === "string" && text.trim().length > 0);
    }
    return { made_at: raw.made_at, companion_id: raw.companion_id, lines };
  } catch { return null; }
}

function atomicWrite(path: string, bytes: Uint8Array): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, bytes);
  renameSync(temp, path);
}

function dedupe(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const text of texts) {
    const trimmed = text.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    kept.push(trimmed);
  }
  return kept;
}

/** Exactly ten clips per event: the pool first, then the hand-written lines, every text passing the child floor. */
export function poolClips(deviceId: string): PoolClip[] {
  const pool = readPool(deviceId);
  const clips: PoolClip[] = [];
  for (const event of HANDLING_EVENTS) {
    const texts = dedupe([...(pool?.lines[event] ?? []), ...FALLBACK[event]]).filter(sayable).slice(0, POOL_SIZE);
    texts.forEach((text, index) => clips.push({ id: `move-${event}-${String(index + 1).padStart(2, "0")}`, class: "handling", text }));
  }
  return clips.sort((a, b) => a.id.localeCompare(b.id));
}

/** Strips list numbers and surrounding quotes a model likes to add, so only the line itself reaches the floor. */
function cleanLines(raw: string): string[] {
  return raw.split(/\r?\n/).map((line) => line
    .replace(/^\s*(?:[-*•]\s*|\d+[.)]\s*)/, "")
    .replace(/^['“”]+|['“”]+$/g, "")
    .trim()).filter(Boolean);
}

function personaPromptFor(deviceId: string): string {
  return composePersonaPrompt(resolvePersona(robotCompanionOf(deviceId)?.id), "spoken");
}

// Anyone in the room can hear these lines, so both calls are written under the child topic block.
async function askForLines(event: HandlingEvent, voicePrompt: string, previous: readonly string[], completion: typeof complete): Promise<string[]> {
  const result = await completion("chat", withTopicBlock(topicBlockFor("child"), [
    { role: "system", content: `${voicePrompt}\nYou write short spoken lines for a small home robot. Plain speech, no emoji, no lists inside a line.` },
    {
      role: "user",
      content: [
        `The robot was just ${EVENT_PAST[event]}. Write exactly ${POOL_SIZE} short lines it could say in that moment.`,
        "One line per line of your answer, nothing else. Each line under twelve words, warm and family friendly.",
        "The listener may be a child. Never ask a question: the robot cannot hear the answer.",
        NO_PLACE_CLAIM,
        "Do not repeat these lines already in the pool:",
        ...(previous.length ? previous.map((text) => `- ${text}`) : ["- none yet"]),
      ].join("\n"),
    },
  ]), { max_tokens: 300, thinking: false });
  if (!result.ok) return [];
  return cleanLines(result.value.text).filter(sayable);
}

const EVENT_PAST: Record<HandlingEvent, string> = {
  carry: "picked up and lifted into someone's hands",
  held: "still being carried somewhere",
  tipped: "tilted or gently shaken while someone holds it",
  down: "just set down again after being carried",
};

export async function refreshHandlingPool(deviceId: string, deps: { complete?: typeof complete; now?: number } = {}): Promise<boolean> {
  const now = deps.now ?? Date.now();
  const companionId = robotCompanionOf(deviceId)?.id ?? "";
  const previous = readPool(deviceId);
  if (previous && now - previous.made_at < DAY_MS && previous.companion_id === companionId) return false;
  const completion = deps.complete ?? complete;
  const voicePrompt = personaPromptFor(deviceId);
  const oldLines = HANDLING_EVENTS.flatMap((event) => previous?.lines[event] ?? []);
  const lines = emptyLines();
  let failures = 0;
  let changed = false;
  for (const event of HANDLING_EVENTS) {
    let fresh: string[] = [];
    try { fresh = await askForLines(event, voicePrompt, previous?.lines[event] ?? [], completion); } catch { /* counted below: no lines */ }
    if (!fresh.length) failures += 1;
    lines[event] = dedupe([...fresh, ...(previous?.lines[event] ?? [])]);
    if (fresh.length) changed = true;
  }
  if (failures === HANDLING_EVENTS.length) return false;
  const pool: PoolFile = { made_at: now, companion_id: companionId, lines };
  makeDir(join(ROOT, deviceId), { recursive: true });
  atomicWrite(poolPath(deviceId), new TextEncoder().encode(`${JSON.stringify(pool, null, 2)}\n`));
  return changed;
}

export async function liveHandlingLine(
  deviceId: string,
  event: HandlingEvent,
  deps: { complete?: typeof complete; now?: number; budgetMs?: number; voice?: string; synthesize?: typeof synthesizeRecordedSpeech } = {},
): Promise<{ text: string; bytes: Uint8Array; contentType: string; voice?: string } | null> {
  const now = deps.now ?? Date.now();
  // PLACEMENT-01: in someone's hands the robot stands nowhere. What it had worked out about its place is over, so a line written
  // when it is set down again has nothing to claim until it has looked around from the new spot.
  clearPlacement(deviceId);
  const remembered = recentLines.get(deviceId) ?? { texts: [], at: null };
  if (inFlight.has(deviceId) || (remembered.at !== null && now - remembered.at < RATE_GAP_MS)) return null;
  inFlight.add(deviceId);
  const completion = deps.complete ?? complete;
  const speak = deps.synthesize ?? synthesizeRecordedSpeech;
  const budgetMs = deps.budgetMs ?? 800;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => { abort.abort(); resolve(null); }, budgetMs); });
  const work = (async (): Promise<{ text: string; bytes: Uint8Array; contentType: string; voice?: string } | null> => {
    const voicePrompt = personaPromptFor(deviceId);
    const result = await completion("chat", withTopicBlock(topicBlockFor("child"), [
      { role: "system", content: `${voicePrompt}\nYou write short spoken lines for a small home robot. Plain speech, no emoji.` },
      {
        role: "user",
        content: [
          `The robot was just ${EVENT_PAST[event]}. Say one short line about it, at most sixteen words.`,
          "The listener may be a child. One line only, nothing else. Never ask a question.",
          event === "down" ? NO_PLACE_CLAIM : `${NO_PLACE_CLAIM} It is in someone's hands.`,
        ].join("\n"),
      },
    ]), { max_tokens: 120, thinking: false, signal: abort.signal });
    if (!result.ok || abort.signal.aborted) return null;
    const text = cleanLines(result.value.text)[0];
    if (!text || !sayable(text)) return null;
    if (remembered.texts.includes(text)) return null;
    const speech = await speak(text, deps.voice);
    if (!speech.ok) return null;
    return { text, bytes: new Uint8Array(await new Response(speech.value.stream).arrayBuffer()), contentType: speech.value.contentType, voice: deps.voice };
  })().catch(() => null);
  try {
    const line = await Promise.race([work, deadline]);
    if (!line) return null;
    remembered.texts = [...remembered.texts, line.text].slice(-RECENT_LIMIT);
    remembered.at = now;
    recentLines.set(deviceId, remembered);
    return line;
  } finally { clearTimeout(timer); inFlight.delete(deviceId); }
}

export function __resetHandlingForTests(): void { recentLines.clear(); inFlight.clear(); }