// PREP-29 (docs/design/work-status-records-2026-12-30.md): where one chat stands, read from its own records.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { artifacts, conversations, conversationTurns, musicJobs, pictureJobs, videoJobs } from "@/db/schema";
import { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { activityItemsFor } from "@/lib/activity";
import { getConversation } from "@/lib/conversationHistory";
import { compareHlc } from "@/lib/hlc";
import { waitingCard } from "@/lib/waitingCard";
import { clipLine } from "@/lib/workStatus/clip";
import { jobResults, jobTask } from "@/lib/workStatus/job";
import { pageTasks, type TaskRead } from "@/lib/workStatus/page";
import { projectIdsOfChat, projectStatus } from "@/lib/workStatus/project";
import type { PersonRow } from "@/types";

/** The media jobs this chat started, by their Activity ids: one row each, under Activity's lock and child rules. */
function jobsOfChat(person: PersonRow, id: string) {
  const idsOf = (table: typeof pictureJobs | typeof videoJobs | typeof musicJobs) =>
    db.select({ id: table.id }).from(table).where(and(eq(table.conversationId, id), eq(table.personId, person.id))).all().map((row) => row.id);
  return activityItemsFor(person, { picture: idsOf(pictureJobs), video: idsOf(videoJobs), song: idsOf(musicJobs) }).sort((a, b) => a.at.localeCompare(b.at));
}

export function chatStatus(person: PersonRow, id: string, read?: TaskRead): WorkStatus | null {
  const found = getConversation(person, id);
  // The viewer's own work only (rule 6a): getConversation also lets an admin read a child's chat.
  if (!found.ok || found.value.person !== person.id) return null;
  const chat = found.value;
  const ref = { kind: "chat", id };
  const stored = db.select({ pendingAsk: conversations.pendingAsk }).from(conversations).where(eq(conversations.id, id)).get();
  const card = chat.mode === "temporary" ? null : waitingCard(stored?.pendingAsk ?? null, person.id);
  const running = db.select({ id: conversationTurns.id }).from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, id), eq(conversationTurns.status, "running"))).limit(1).get();
  const made = db.select().from(artifacts).where(and(eq(artifacts.conversationId, id), eq(artifacts.isCurrent, true))).orderBy(asc(artifacts.createdAt)).all();
  const jobs = jobsOfChat(person, id);
  const started = projectIdsOfChat(person, id).flatMap((projectId) => projectStatus(person, projectId) ?? []);
  const tasks: WorkStatus["tasks"] = [...jobs.map(jobTask), ...started.map((project): WorkStatus["tasks"][number] => ({ id: project.ref.id, text: project.goal?.text ?? "A project", about: "A background project this chat started.", state: project.state === "finished" ? "done" : project.state === "working" ? "running" : project.state === "problem" ? "failed" : project.state === "stopped" ? "skipped" : "pending", steps: project.tasks.length, helper: null }))];
  const results: WorkStatus["results"] = [...made.map((row): WorkStatus["results"][number] => ({ id: row.id, label: clipLine(row.title, 200) || "A document", state: "ready", line: null, at: row.createdAt, open: null, thumb: null })), ...jobs.flatMap(jobResults)];
  const busy = running || tasks.some((task) => task.state === "running");
  const firstMessage = chat.title?.trim() ? null : db.select({ text: conversationTurns.userText }).from(conversationTurns)
    .where(eq(conversationTurns.conversationId, id)).orderBy(asc(conversationTurns.createdAt)).limit(1).get()?.text;
  const goalText = clipLine(chat.title?.trim() || firstMessage || "", 120);
  const question = card ? clipLine(card.prompt, 300) || "Waiting for your answer" : null;
  return WorkStatus.parse({
    ref,
    goal: goalText ? { text: goalText, source: chat.title?.trim() ? "title" : "first_message" } : null,
    state: card ? "needs_you" : busy ? "working" : results.length || tasks.length ? "finished" : "quiet",
    line: question,
    progress: null,
    own_progress: null,
    needs_you: question ? [{ id: `ask:${id}`, line: question, ref, action: "show" }] : [],
    ...pageTasks(tasks, read),
    helpers: [],
    results,
    claim_gap: null,
    provenance: "Read from the chat",
    hlc: made.reduce((newest, row) => (compareHlc(row.hlc, newest) > 0 ? row.hlc : newest), chat.hlc),
  });
}
