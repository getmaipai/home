// HOME-01: the helper thread. Every adult has at most one, an ordinary chat tied to their default companion. What the helper does
// unprompted (a brief, a question a task needs answered, a finished task report) is posted into it as one assistant message from that
// companion, and the notice for it opens the thread at that message. A reply in the thread to a waiting task question resumes the task
// through the same functions the task page uses. No second store and no second chat screen: the rows are `conversations` and
// `conversation_turns`, marked by `conversations.helper` (one per person, enforced by a partial unique index).
//
// Privacy: owner only. Reading goes through the same person check as any chat (`canAccessPerson` lets an owner or admin see a child's
// chats, never another adult's, and a child gets no helper thread at all). A post writes no episode and no judge pass, so no
// companion's memory ever reads what the helper said unprompted (COMP-06 keeps a background run to its own companion's memories).
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { conversations, conversationTurns, errands, people } from "@/db/schema";
import { audienceBand, isAdultBand, isAdultRole } from "@/lib/audience";
import { urlCarriesPrivateDetails } from "@/lib/fetchPrivacy";
import { householdPrivateDetails } from "@/lib/householdPrivateDetails";
import { nextHlc } from "@/lib/hlc";
import { trigger } from "@/lib/notifications";
import type { AnsweredBy } from "@/wire";
import type { PersonRow } from "@/types";

/** The plugin id a helper post carries (the window replays such a turn as the companion's own words) and the thread's fixed title. */
export const HELPER_POST_PLUGIN_ID = "helper";
export const HELPER_THREAD_TITLE = "From your helper";
/** The one line a reply that answered a waiting task question gets: the task resumes, and no model turn runs. */
export const HELPER_ANSWER_ACK = "Thanks, I will carry on with that and tell you here when it is done.";

// The conversation store, the companion list and the turn machine are loaded inside the functions that need them, never at the top: this
// file is imported by conversationHistory.ts and by the errand module, and a static import back would close a module cycle.

export type HelperPost = { kind: "brief" | "question" | "report"; text: string; errandId?: string; end?: boolean };
const END_MARK = JSON.stringify(["helper.end"]);
export type HelperPosted = { conversationId: string; turnId: string };

/** The one definition of who may use a helper thread, asked on every path (make, post, list, read, resume, answer): an adult role and the
 * adult band, checked now, not when the thread was made. A person who became a teen or child loses all of it. */
export const canUseHelperThread = (person: PersonRow): boolean => isAdultRole(person.role) && isAdultBand(audienceBand(person));

export const helperThreadLink = (posted: HelperPosted): string => `/chat?conversation=${encodeURIComponent(posted.conversationId)}&turn=${encodeURIComponent(posted.turnId)}`;
const taskPage = (errandId: string): string => `/activity/tasks/${encodeURIComponent(errandId)}`;

/** The person's helper thread id, or null when none was made yet (it is made on first need, not at signup). */
export function helperThreadId(personId: string): string | null {
  return db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.personId, personId), eq(conversations.helper, true))).get()?.id ?? null;
}

/** The one helper thread of this adult: found, or made on this first need. Null for anyone who may not have one. A thread the person
 * deleted comes back (the database holds one row per person), and it follows the person's current default companion. */
export async function ensureHelperThread(person: PersonRow): Promise<string | null> {
  if (!canUseHelperThread(person)) return null;
  const { currentCompanionId } = await import("@/lib/companionsApp");
  const { insertHelperConversation } = await import("@/lib/conversationHistory");
  // Everything below runs without a pause, so two callers in one process cannot both find none; the unique index covers any other writer.
  const companionId = currentCompanionId(person);
  const found = db.select().from(conversations).where(and(eq(conversations.personId, person.id), eq(conversations.helper, true))).get();
  if (!found) {
    try { return insertHelperConversation(person, companionId); }
    catch (error) {
      const raced = helperThreadId(person.id);
      if (raced) return raced;
      throw error;
    }
  }
  const revive = found.status === "deleted";
  if (revive || found.companionId !== companionId) {
    db.update(conversations).set({ ...(revive ? { status: "closed", archived: false, title: HELPER_THREAD_TITLE } : {}), companionId, hlc: nextHlc(), updatedAt: new Date().toISOString() }).where(eq(conversations.id, found.id)).run();
  }
  return found.id;
}

async function answeredByCompanion(companionId: string | null): Promise<AnsweredBy | null> {
  try {
    // Imported late: the turn machine pulls in most of the hub, and a static import here would close a module cycle.
    const { answeredByFor } = await import("@/lib/turnMachine/turnNext");
    const { resolvePersona } = await import("@/lib/persona");
    return answeredByFor(resolvePersona(companionId ?? "default"), "conversation");
  } catch {
    return null;
  }
}

/** One message from the person's companion. Null (and nothing written) when this person may not have a helper thread. */
export async function postToHelperThread(person: PersonRow, post: HelperPost): Promise<HelperPosted | null> {
  const conversationId = await ensureHelperThread(person);
  if (!conversationId) return null;
  const companionId = db.select({ companionId: conversations.companionId }).from(conversations).where(eq(conversations.id, conversationId)).get()?.companionId ?? null;
  const text = post.errandId ? `${post.text}\n\n[Open the task](${taskPage(post.errandId)})` : post.text;
  const turnId = (await import("@/lib/conversationHistory")).appendAssistantPost(person, conversationId, { replyText: text, answeredBy: await answeredByCompanion(companionId), pluginId: HELPER_POST_PLUGIN_ID, commandId: post.errandId ?? null, rules: post.end ? END_MARK : null });
  return { conversationId, turnId };
}

/** The notifier a morning note hands its one notice to: the note is posted into the thread first, and its notice opens the thread at it.
 * Anything but the note itself (a failure line) is sent as it was. */
export function helperBriefNotify(person: PersonRow): (typeId: string, vars: Record<string, string>, personId: string) => Promise<void> {
  return async (typeId, vars, personId) => {
    let link: string | undefined;
    if (typeId === "brief.ready" && personId === person.id) {
      const posted = await postToHelperThread(person, { kind: "brief", text: vars.text ?? "" }).catch(() => null);
      if (posted) link = helperThreadLink(posted);
    }
    await trigger(typeId, link ? { ...vars, link } : vars, { personId });
  };
}

/** A goal as a quoted phrase: about 80 characters, cut on a word boundary with the ellipsis inside the quotes, and never left holding an
 * opened bracket. */
export function quotedGoal(goal: string): string {
  const text = goal.trim().replace(/\s+/g, " ");
  if (text.length <= 80) return `"${text}"`;
  let cut = text.slice(0, 80);
  if (text[80] !== " ") cut = cut.slice(0, Math.max(cut.lastIndexOf(" "), 1));
  const open = cut.lastIndexOf("(");
  if (open > 0 && open > cut.lastIndexOf(")")) cut = cut.slice(0, open);
  return `"${cut.replace(/[\s,;:.\-(]+$/, "")}…"`;
}

/** One address as the thread may show it: host and path only. No userinfo, query or fragment; an address with a token-like path segment
 * (a long mixed or hex run), one that is not http(s), or one that carries household private details is dropped (null). */
export function safeSourceAddress(url: string, goal: string): string | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (urlCarriesPrivateDetails(url, householdPrivateDetails(), [goal])) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.some((segment) => /^[0-9a-f]{16,}$/i.test(segment) || (segment.length >= 20 && /\d/.test(segment) && /[a-z]/i.test(segment) && /^[\w-]+$/.test(segment)))) return null;
  return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "")}`;
}

/** The task's own result with every address cut to host and path (or removed), so the post never carries more than a safe source line would. */
function scrubAddresses(text: string, goal: string): string {
  return text.replace(/https?:\/\/[^\s)>\]]+/gi, (match) => safeSourceAddress(match.replace(/[.,;:!?]+$/, ""), goal) ?? "[link removed]");
}

/** What one task message says. A choice question lists its choices by number, because a reply in the thread picks one by its number. */
function errandText(row: typeof errands.$inferSelect, kind: "question" | "done" | "stopped"): string {
  const reason = (row.error ?? "").trim();
  if (kind === "stopped") {
    return row.status === "failed"
      ? `${`I could not finish it: ${reason || "something went wrong"}`.replace(/([^.!?])$/, "$1.")}\n\nTask: ${quotedGoal(row.goal)}`
      : `${`I stopped this task${reason ? `: ${reason}` : "."}`.replace(/([^.!?])$/, "$1.")}\n\nTask: ${quotedGoal(row.goal)}`;
  }
  if (kind === "done") {
    // A short report: the task's own written result and its sources. Page text the task read is never part of it.
    const result = scrubAddresses((row.result ?? "").trim(), row.goal);
    const picked = row.choices.find((choice) => choice.url === row.link);
    if (!result && picked) {
      const address = safeSourceAddress(picked.url, row.goal);
      return `I finished ${quotedGoal(row.goal)}.\n\nYou picked ${picked.title.slice(0, 160)}${picked.detail ? ` (${picked.detail.slice(0, 200)})` : ""}. I recorded your choice.${address ? `\n\nSources:\n- ${address}` : ""}`;
    }
    const sources = row.found.flatMap((item) => { const address = safeSourceAddress(item.url, row.goal); return address ? [`- ${address}`] : []; });
    return `${result ? `I finished ${quotedGoal(row.goal)}.\n\n${result}` : `I looked into ${quotedGoal(row.goal)}, but I could not find anything that answers this.`}${sources.length ? `\n\nSources:\n${[...new Set(sources)].slice(0, 5).join("\n")}` : ""}`;
  }
  if (row.step === "ask" && row.choices.length > 0) {
    return `${row.question ?? "Which one should I open?"}\n\n${row.choices.map((choice, index) => `${index + 1}. ${choice.title}`).join("\n")}\n\nReply here with a number and I will carry on.`;
  }
  return `${row.question ?? "I need one answer to carry on."}\n\nReply here and I will carry on.`;
}

/** A private task's question or finished report, posted into its owner's thread. Returns the link a notice should open (the thread at
 * the message), or null when nothing was posted (a household task, a person with no thread, a task that is gone). Never throws. */
export async function helperLinkForErrand(errandId: string, kind: "question" | "done" | "stopped"): Promise<string | null> {
  try {
    const row = db.select().from(errands).where(eq(errands.id, errandId)).get();
    if (!row || row.visibility !== "private") return null;
    const person = db.select().from(people).where(eq(people.id, row.personId)).get();
    if (!person || !canUseHelperThread(person)) return null;
    // One plain line for each end of a task, however many times something asks: a second ask finds the first and posts nothing.
    if (kind !== "question") {
      const threadId = helperThreadId(person.id);
      const earlier = threadId ? db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.conversationId, threadId), eq(conversationTurns.commandId, row.id), eq(conversationTurns.rules, END_MARK))).get() : undefined;
      if (earlier && threadId) return helperThreadLink({ conversationId: threadId, turnId: earlier.id });
    }
    const posted = await postToHelperThread(person, { kind: kind === "question" ? "question" : "report", text: errandText(row, kind), errandId: row.id, ...(kind === "question" ? {} : { end: true }) });
    return posted ? helperThreadLink(posted) : null;
  } catch (error) {
    console.error(`[helperThread] could not post a task message: ${error instanceof Error ? error.message : "unknown"}`);
    return null;
  }
}

/** A message the person sent in their helper thread. When the newest task question it holds is still waiting, the message answers it
 * through the task's own resume functions (the words for a free-text question, a number for a choice) and this returns true. Any other
 * chat, any other message and any question already answered return false and change nothing. */
export async function answerFromHelperThread(person: PersonRow, conversationId: string, text: string): Promise<boolean> {
  if (!canUseHelperThread(person) || helperThreadId(person.id) !== conversationId) return false;
  const posts = db.select({ commandId: conversationTurns.commandId }).from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, conversationId), eq(conversationTurns.pluginId, HELPER_POST_PLUGIN_ID), isNotNull(conversationTurns.commandId)))
    .orderBy(desc(conversationTurns.createdAt), desc(conversationTurns.id)).all();
  // Imported late: the errand module imports this one to post its messages.
  const { answerErrand, answerTaskQuestion, readableErrand } = await import("@/lib/errands/errand");
  for (const post of posts) {
    const row = post.commandId ? readableErrand(person.id, post.commandId) : undefined;
    if (!row || row.personId !== person.id || row.status !== "waiting") continue;
    if (row.step === "task_step") return answerTaskQuestion(person.id, row.id, text) !== null;
    const picked = /^\s*([1-3])\b/.exec(text);
    return row.step === "ask" && picked ? answerErrand(person.id, row.id, Number(picked[1]) - 1) !== null : false;
  }
  return false;
}
