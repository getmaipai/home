// Track 5 (speed): what one stream wake sends. The new tail comes from the indexed seq cursor and the messages the journal says changed
// come by id, so a wake reads O(new + changed) rows however long the transcript is. A journal gap costs one full read, then it is exact again.
import { codingChangesSince, framesAfter } from "@/lib/codingStream";
import { listCodingMessages, listCodingMessagesAfter, listCodingMessagesByIds, type CodingMessageWire } from "@/lib/codingTranscript";
import type { PersonRow } from "@/types";

export interface StreamState { cursor: number; generation: number | null; sent: Map<string, { seq: number; parts: string }> }
export const newStreamState = (cursor: number): StreamState => ({ cursor, generation: null, sent: new Map() });

/** `generation` is the change generation read BEFORE this call; `initial` is a first read the caller already made (the replay source). */
/** `journaled` are ids the durable journal says changed: one at or below the cursor is compared even when this connection never sent it. */
export function streamDelta(person: PersonRow, sessionId: string, state: StreamState, generation: number, initial?: CodingMessageWire[], journaled: string[] = []): { frames: unknown[]; rowsRead: number } {
  const frames: unknown[] = []; let rowsRead = 0;
  let messages: CodingMessageWire[]; let changed: CodingMessageWire[] = [];
  const since = state.generation === null ? null : codingChangesSince(sessionId, state.generation);
  if (initial) { messages = initial; rowsRead = initial.length; changed = initial; }
  else if (since && since.complete) {
    messages = listCodingMessagesAfter(person.id, sessionId, state.cursor); rowsRead = messages.length;
    const ids = [...since.ids].filter((id) => state.sent.has(id));
    changed = listCodingMessagesByIds(person.id, sessionId, ids); rowsRead += changed.length;
  } else if (state.generation === null) {
    messages = listCodingMessagesAfter(person.id, sessionId, state.cursor); rowsRead = messages.length;
  } else { messages = listCodingMessages(person.id, sessionId); rowsRead = messages.length; changed = messages; }
  const held = journaled.length ? listCodingMessagesByIds(person.id, sessionId, journaled).filter((m) => m.seq <= state.cursor) : [];
  rowsRead += held.length;
  for (const message of held) if (!state.sent.has(message.id)) state.sent.set(message.id, { seq: message.seq, parts: "" });
  changed = [...held, ...changed];
  for (const frame of framesAfter(messages, state.cursor)) {
    frames.push(frame); state.cursor = frame.seq; state.sent.set(frame.data.id, { seq: frame.seq, parts: JSON.stringify(frame.data.parts) });
  }
  // Updates only for messages this connection already sent; a seq cursor cannot resume an old message revision.
  const fresh = new Set(frames.map((f) => (f as { seq: number }).seq));
  for (const message of changed) {
    const old = state.sent.get(message.id);
    if (!old || fresh.has(message.seq)) continue;
    const parts = JSON.stringify(message.parts);
    if (old.parts !== parts) { frames.push({ seq: message.seq, type: "coding_message_update", data: message }); state.sent.set(message.id, { seq: message.seq, parts }); }
  }
  state.generation = generation;
  return { frames, rowsRead };
}
