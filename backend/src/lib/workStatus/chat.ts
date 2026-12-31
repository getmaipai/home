// PREP-29 (docs/design/work-status-records-2026-12-30.md): where one chat stands, read from its own records.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { artifacts, conversations, conversationTurns, musicJobs, pictureJobs, videoJobs } from "@/db/schema";
import { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { activityItemsFor } from "@/lib/activity";
import { getConversation, hasRunningTurn } from "@/lib/conversationHistory";
import { compareHlc } from "@/lib/hlc";
import { waitingCard } from "@/lib/waitingCard";
import { clipLine } from "@/lib/workStatus/clip";
import { codingStatus } from "@/lib/workStatus/coding";
import { jobResults, jobTask } from "@/lib/workStatus/job";
import { pageTasks, type TaskRead } from "@/lib/workStatus/page";
import { projectIdsOfChat, projectStatus } from "@/lib/workStatus/project";
import type { PersonRow } from "@/types";

/** The coding session behind this chat (the link the chat draws its code cards from), with every page of its tasks. The supplier keeps its own owner and age gates. */
function codingOfChat(person: PersonRow, sessionId: string | null): { status: WorkStatus; tasks: WorkStatus["tasks"] } | null {
  const status = sessionId ? codingStatus(person, sessionId, { filter: "all" }) : null;
  if (!status) return null;
  const tasks = [...status.tasks];
  for (let offset = status.next_task_offset; typeof offset === "number"; ) {
    const page = codingStatus(person, sessionId!, { filter: "all", offset });
    tasks.push(...(page?.tasks ?? []));
    offset = page?.next_task_offset;
  }
  // Steps are read per coding session, not per chat, so a row here opens none.
  return { status, tasks: tasks.map((task) => ({ ...task, steps: 0 })) };
}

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
  const stored = db.select({ pendingAsk: conversations.pendingAsk, codingSessionId: conversations.codingSessionId }).from(conversations).where(eq(conversations.id, id)).get();
  const card = chat.mode === "temporary" ? null : waitingCard(stored?.pendingAsk ?? null, person.id);
  const running = hasRunningTurn(id);
  const made = db.select().from(artifacts).where(and(eq(artifacts.conversationId, id), eq(artifacts.isCurrent, true))).orderBy(asc(artifacts.createdAt)).all();
  const jobs = jobsOfChat(person, id);
  const started = projectIdsOfChat(person, id).flatMap((projectId) => projectStatus(person, projectId) ?? []);
  const coding = codingOfChat(person, stored?.codingSessionId ?? null);
  const tasks: WorkStatus["tasks"] = [...(coding?.tasks ?? []), ...jobs.map(jobTask), ...started.map((project): WorkStatus["tasks"][number] => ({ id: project.ref.id, text: project.goal?.text ?? "A project", about: "A background project this chat started.", state: project.state === "finished" ? "done" : project.state === "working" ? "running" : project.state === "problem" ? "failed" : project.state === "stopped" ? "skipped" : "pending", steps: project.tasks.length, helper: null }))];
  const results: WorkStatus["results"] = [...made.map((row): WorkStatus["results"][number] => ({ id: row.id, label: clipLine(row.title, 200) || "A document", state: "ready", line: null, at: row.createdAt, open: null, thumb: null })), ...jobs.flatMap(jobResults), ...(coding?.status.results ?? [])];
  const busy = running || tasks.some((task) => task.state === "running");
  const firstMessage = chat.title?.trim() ? null : db.select({ text: conversationTurns.userText }).from(conversationTurns)
    .where(eq(conversationTurns.conversationId, id)).orderBy(asc(conversationTurns.createdAt)).limit(1).get()?.text;
  const goalText = clipLine(chat.title?.trim() || firstMessage || "", 120);
  const question = card ? clipLine(card.prompt, 300) || "Waiting for your answer" : null;
  const needs: WorkStatus["needs_you"] = [...(question ? [{ id: `ask:${id}`, line: question, ref, action: "show" as const }] : []), ...(coding?.status.needs_you ?? [])];
  const helpers = coding?.status.helpers ?? [];
  const codingState = coding && coding.status.state !== "quiet" && coding.status.state !== "finished" ? coding.status.state : null;
  return WorkStatus.parse({
    ref,
    goal: goalText ? { text: goalText, source: chat.title?.trim() ? "title" : "first_message" } : null,
    state: needs.length ? "needs_you" : busy ? "working" : codingState ?? (results.length || tasks.length || helpers.length || coding?.status.state === "finished" ? "finished" : "quiet"),
    line: needs[0]?.line ?? coding?.status.line ?? null,
    progress: coding?.status.progress ?? null,
    own_progress: coding?.status.own_progress ?? null,
    needs_you: needs,
    ...pageTasks(tasks, read),
    helpers,
    results,
    claim_gap: coding?.status.claim_gap ?? null,
    provenance: "Read from the chat",
    hlc: [...made.map((row) => row.hlc), ...(coding ? [coding.status.hlc] : [])].reduce((newest, hlc) => (compareHlc(hlc, newest) > 0 ? hlc : newest), chat.hlc),
  });
}
