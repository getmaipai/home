// MADE-FOR-YOU-01: what Home made for a person when they were not in the chat: the reply of each finished scheduled task and
// each errand that ended with a choice. One list, newest first, own rows only. A task result is an artifact row that names its
// origin; an errand already has its own record, so it is listed from there and never copied (one definition, one store).
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { artifacts, errands } from "@/db/schema";
import type { PersonRow } from "@/types";

export type MadeItem = {
  id: string;
  title: string;
  origin: "task" | "errand";
  created_at: string;
  /** Where Open goes: a task's reply is its own chat turn; an errand's is the Errands screen. */
  open: { conversation_id: string; turn_id: string } | { errand_id: string };
};

const TITLE_MAX = 80;
export const madeTitle = (text: string): string => {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line || "A scheduled task";
};

export function listMadeForYou(actor: PersonRow): MadeItem[] {
  const tasks = db.select().from(artifacts)
    .where(and(eq(artifacts.createdBy, actor.id), eq(artifacts.isCurrent, true), isNotNull(artifacts.originKind)))
    .orderBy(desc(artifacts.createdAt)).all()
    .map((row): MadeItem => ({ id: row.id, title: row.title, origin: "task", created_at: row.createdAt, open: { conversation_id: row.conversationId, turn_id: row.turnId } }));
  const errandItems = db.select().from(errands).where(and(eq(errands.personId, actor.id), eq(errands.status, "done"), isNull(errands.deletedAt))).all()
    .map((row): MadeItem => ({ id: row.id, title: madeTitle(row.goal), origin: "errand", created_at: row.updatedAt, open: { errand_id: row.id } }));
  return [...tasks, ...errandItems].sort((a, b) => b.created_at.localeCompare(a.created_at));
}
