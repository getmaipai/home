// The one memory rule for speech a bot heard (docs/design/bot-heard-memory-2027-01-01.md). A bot's microphone hears the television, the
// radio and every other loudspeaker as well as people, so words it heard are saved to the household's memory only when there is enough
// independent evidence that a live person in the room said them to the bot. This module alone decides that, once per heard line, and
// every place that writes a memory, a learned fact or a people record from a bot turn asks it. Typed chat and the web app never come
// here. It keeps a verdict per turn id in this process's memory: two tokens, never words, a name or a title.
import { sourceGateVerdict } from "@/lib/peopleGate";
import { heldMediaTitle } from "@/lib/perception/mediaDialogue";
import { whatIsPlaying } from "@/lib/perception/whatIsPlaying";
import { nameUse } from "@/lib/robotAddressed";
import type { SourceKind } from "@/lib/robotSourceLabel";
import { noteTurnStage } from "@/lib/robotTurnTrace";

/** Why a heard line may or may not be saved. A token for the turn record: at most 20 characters, so `mem:refused:<reason>` fits a trace reason. */
export type HeardMemoryReason =
  | "face_at_voice" | "name_and_voice" | "name_and_wake" | "name_and_content"
  | "source_screen" | "own_voice" | "name_alone" | "no_evidence";

export interface HeardMemoryDecision { allow: boolean; reason: HeardMemoryReason }

/** What Home knows about one heard line. Every field is a fact from another module; none is read from the words except the name. */
export interface HeardMemoryCues {
  /** The room map's source label for the line (robotSourceLabel). */
  source?: SourceKind;
  /** A live face sat where the voice came from while the line was spoken. */
  faceAtVoice?: boolean;
  /** The line speaks to the bot by name. */
  nameAddressed?: boolean;
  /** The voice matched a person Home knows. */
  knownVoice?: boolean;
  /** The line came from where the wake word was just said. */
  wakeDirection?: boolean;
  /** Home has identified what is playing in the room, so a remark about it has something to mean. */
  contentIdentified?: boolean;
}

const refuse = (reason: HeardMemoryReason): HeardMemoryDecision => ({ allow: false, reason });
const allow = (reason: HeardMemoryReason): HeardMemoryDecision => ({ allow: true, reason });

/** A bot turn that arrived with no verdict: nothing is known about who spoke, so nothing is saved. */
export const NO_EVIDENCE: HeardMemoryDecision = refuse("no_evidence");

/**
 * The rule, in order. Pure: the cues in, the verdict out.
 * 1. The bot's own voice is never a person.
 * 2. A live face at the voice is a person, whatever else is in that direction.
 * 3. A line the room map labels as a screen or loudspeaker is never saved.
 * 4. The bot's name counts only with one more independent cue: a known voice, the wake direction, or identified content.
 *    A loudspeaker can say the name, so the name alone saves nothing, and neither do the words alone.
 */
export function decideHeardMemory(cues: HeardMemoryCues): HeardMemoryDecision {
  if (cues.source === "own_voice") return refuse("own_voice");
  if (cues.faceAtVoice === true) return allow("face_at_voice");
  if (cues.source === "screen") return refuse("source_screen");
  if (cues.nameAddressed === true) {
    if (cues.knownVoice === true) return allow("name_and_voice");
    if (cues.wakeDirection === true) return allow("name_and_wake");
    if (cues.contentIdentified === true) return allow("name_and_content");
    return refuse("name_alone");
  }
  return refuse("no_evidence");
}

/** Whether Home has worked out what is playing where this bot is: a title it just read off the screen, or what a player reports. */
export async function contentIdentifiedFor(deviceId: string, now = Date.now()): Promise<boolean> {
  if (heldMediaTitle(deviceId, now) !== null) return true;
  try { return (await whatIsPlaying(deviceId)) !== null; } catch { return false; }
}

/**
 * The verdict for one line. Identified content is looked up only when it could change the answer (the name is in the line and nothing
 * stronger has decided), so an ordinary line costs no lookup.
 */
export async function heardMemoryFor(cues: Omit<HeardMemoryCues, "contentIdentified">, deviceId: string | undefined, content: (deviceId: string) => Promise<boolean> = contentIdentifiedFor): Promise<HeardMemoryDecision> {
  const first = decideHeardMemory(cues);
  if (first.reason !== "name_alone" || !deviceId) return first;
  return decideHeardMemory({ ...cues, contentIdentified: await content(deviceId) });
}

/**
 * The verdict for a bot turn that came over the plain turn route, from what the bot sent with it: its source evidence for the line (a
 * live face at the voice) and the speaker evidence (a confirmed voice). This route carries no room-map label, so nothing here can say a
 * line came from a screen: identified content is not a cue on it, and a bot that sends no evidence saves nothing.
 */
export function heardMemoryForRequest(input: { text: string; names: readonly string[]; sourceEvidence: unknown; speakerEvidence?: { basis: string; level: string } | null }): HeardMemoryDecision {
  const voice = input.speakerEvidence?.level === "confirmed" && (input.speakerEvidence.basis === "voice" || input.speakerEvidence.basis === "voice_and_face");
  return decideHeardMemory({ faceAtVoice: sourceGateVerdict(input.sourceEvidence).pass, nameAddressed: nameUse(input.text, [...input.names]) === "address", knownVoice: voice });
}

const KEPT_TURNS = 500;
const byTurn = new Map<string, HeardMemoryDecision>();

/** Records the verdict for a bot turn. The latest verdict for a turn id stands (an answer prepared early gets its verdict when it is used). */
export function noteHeardMemory(turnId: string, decision: HeardMemoryDecision): void {
  byTurn.delete(turnId);
  byTurn.set(turnId, decision);
  if (byTurn.size > KEPT_TURNS) byTurn.delete(byTurn.keys().next().value!);
}

/** The reason a turn's words may not be saved, or null when they may: a typed or web-app turn (no verdict), or a heard line that passed. */
export function heardMemoryRefusal(turnId: string | null | undefined): HeardMemoryReason | null {
  if (!turnId) return null;
  const decision = byTurn.get(turnId);
  return decision && !decision.allow ? decision.reason : null;
}

/** What a person hears when they ask the bot to remember something it will not save. */
export const HEARD_MEMORY_REFUSAL_LINE = "I did not save that, because I could not tell that a person in the room said it. Say it again with my name while I can see you.";

/** The turn record's memory token, and one counted log line. Tokens only: no words, no name, no title. */
export function traceHeardMemory(traceId: string | null | undefined, decision: HeardMemoryDecision): void {
  noteTurnStage(traceId, "transcribed", { reason: `mem:${decision.allow ? "allowed" : "refused"}:${decision.reason}` });
  if (!decision.allow) console.info(`[heard-memory] refused=1 reason=${decision.reason}`);
}

export function __resetHeardMemoryForTests(): void { byTurn.clear(); }
