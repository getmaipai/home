import { completeBackground, type LlmMessage } from "@/lib/llm";
import { remember } from "@/lib/memory";
import { getHouseholdSettingValue } from "@/lib/settings";
import { audienceBand, isAdultBand } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { memoryRecords, people } from "@/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notHeldSql } from "@/lib/discretion/integration";

/** Measured OPENLOOP-01 classifier prompt, shared with its bench. */
export const COMMITMENT_PROMPT = (text: string) => `Read what a person said. Decide whether they committed to doing something themselves in the future: a promise, a plan they own, or a task they said they must do. A past event, a wish, a maybe, a question, a request to you, or something another person will do is NOT a commitment.
Answer with only JSON: {"commitment": true or false, "what": "short phrase or empty", "due": "the day or time they named, or empty"}.
What they said: "${text}"`;

type Judgement = { commitment: boolean; what: string; due: string };
type Judge = (messages: LlmMessage[]) => Promise<{ ok: true; text: string } | { ok: false }>;
let judge: Judge = (messages) => completeBackground(messages, { temperature: 0, thinking: false, dropReasoning: true });
export function __setOpenLoopJudgeForTests(fn: Judge | null): void { judge = fn ?? ((messages) => completeBackground(messages, { temperature: 0, thinking: false, dropReasoning: true })); }

export function classifyCommitment(raw: string): Judgement | null {
  const match = /\{[\s\S]*\}/.exec(raw);
  if (!match) return null;
  try {
    const value = JSON.parse(match[0]) as Record<string, unknown>;
    if (typeof value.commitment !== "boolean" || typeof value.what !== "string" || typeof value.due !== "string") return null;
    return { commitment: value.commitment, what: value.what.trim(), due: value.due.trim() };
  } catch { return null; }
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Only an ISO date, a weekday, today, tonight or tomorrow becomes a date; anything else ("the 14th", "this week") stays undated. */
export function dueAtFrom(due: string, now = new Date()): string | null {
  const at = (date: Date) => { date.setHours(9, 0, 0, 0); return date.toISOString(); };
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(due);
  if (iso) return at(new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const word = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|today|tonight|tomorrow)\b/i.exec(due)?.[1]?.toLowerCase();
  if (!word) return null;
  const date = new Date(now);
  if (word === "tomorrow") date.setDate(date.getDate() + 1);
  else if (WEEKDAYS.includes(word)) date.setDate(date.getDate() + ((WEEKDAYS.indexOf(word) - now.getDay() + 7) % 7 || 7));
  return at(date);
}

/** R5: true only when the stored turn says this adult's own voice matched at the confirmed level (a face alone or a claimed name never counts), their voice print is on, and they were the only person present. */
export function spokenSpeakerConfirmed(input: { personId: string; evidence: { person: string | null; basis: string; level: string } | null; presentJson: string | null; voiceMatchOn: boolean }): boolean {
  const { evidence } = input;
  let present: Array<{ person: string | null; level: string }> | null = null;
  try { present = input.presentJson ? JSON.parse(input.presentJson) : null; } catch { return false; }
  if (!input.voiceMatchOn || !evidence) return false;
  if (evidence.person !== input.personId || evidence.level !== "confirmed" || !["voice", "voice_and_face"].includes(evidence.basis)) return false;
  return present?.length === 1 && present[0]?.person === input.personId && present[0]?.level === "confirmed";
}

export async function maybeRememberCommitment(input: { person: PersonRow; band: string; surface: string; temporary: boolean; spoken: boolean; speakerConfirmed: boolean; text: string }): Promise<import("@maipai/spec/gen/ts/memory-record.js").MemoryRecord | null> {
  if (!isAdultBand(input.band) || !["owner", "admin", "adult"].includes(input.person.role) || input.temporary || !input.text.trim()) return null;
  // R5 (owner decision D2): a spoken commitment is the adult's own memory, so it needs a robot, a voice match at the confirmed level
  // with that adult's voice print on, and nobody else present (spokenSpeakerConfirmed), and the household switch an admin sets.
  const surfaceAllowed = input.spoken
    ? input.speakerConfirmed && getHouseholdSettingValue("voice.spoken_commitments") === true && input.surface === "robot"
    : input.surface === "chat";
  if (!surfaceAllowed) return null;
  try {
    const result = await judge([{ role: "user", content: COMMITMENT_PROMPT(input.text) }]);
    if (!result.ok) return null;
    const parsed = classifyCommitment(result.text);
    if (!parsed?.commitment || !parsed.what) return null;
    const due = dueAtFrom(parsed.due);
    const text = `${input.person.displayName} plans to ${parsed.what}`;
    if (commitmentRows(input.person.id).some((row) => row.text === text)) return null;
    const stored = remember(input.person, { text, category: "commitment", tier: "episodic", scope: "person", person: input.person.id, source: input.spoken ? "open_loop.spoken" : "open_loop.chat", importance: 0.7, due_at: due });
    return stored.ok ? stored.value : null;
  } catch { return null; }
}

function commitmentRows(personId: string): Array<{ id: string; text: string; due_at: string | null }> {
  return db.select({ id: memoryRecords.id, text: memoryRecords.text, due_at: memoryRecords.dueAt }).from(memoryRecords)
    .where(and(eq(memoryRecords.person, personId), eq(memoryRecords.category, "commitment"), eq(memoryRecords.status, "active"), isNull(memoryRecords.deletedAt), notHeldSql())).all();
}

const dayNumber = (date: Date) => Math.round(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / (24 * 3_600_000));

/** An adult's own commitments that are due yesterday, today or tomorrow, so the note names one a few mornings at most. */
export function openCommitmentsFor(personId: string, now = new Date()): Array<{ id: string; text: string; due_at: string | null }> {
  const person = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
  if (!person || !isAdultBand(audienceBand(person))) return [];
  return commitmentRows(personId).filter((row) => row.due_at !== null && Math.abs(dayNumber(new Date(row.due_at)) - dayNumber(now)) <= 1);
}
