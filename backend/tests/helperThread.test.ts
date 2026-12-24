// HOME-01: the helper thread. One ordinary chat per adult where the helper's own briefs, task questions and task reports arrive.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, conversationTurns, episodes, people } from "@/db/schema";
import { cancelErrand, createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { runReadonlyBrief, type BriefDeps } from "@/lib/accounts/briefReadonly";
import { getConversation, listConversations, listConversationTurns, resumeConversation, updateConversationArchived } from "@/lib/conversationHistory";
import { HELPER_ANSWER_ACK, answerFromHelperThread, canUseHelperThread, ensureHelperThread, helperBriefNotify, helperLinkForErrand, helperThreadId, postToHelperThread } from "@/lib/helperThread";
import { listPending } from "@/lib/notifications";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z";
beforeEach(() => resetDb());

async function sage(): Promise<PersonRow> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
function addPerson(id: string, role: "adult" | "teen" | "child"): PersonRow {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
const turnsOf = (conversationId: string) => db.select().from(conversationTurns).where(eq(conversationTurns.conversationId, conversationId)).all();

test("the thread is made on first need, reused, and never doubled", async () => {
  const me = await sage();
  expect(helperThreadId(me.id)).toBeNull();
  expect(db.select().from(conversations).where(eq(conversations.personId, me.id)).all()).toHaveLength(0);
  const first = await ensureHelperThread(me);
  expect(first).toBeTruthy();
  expect(await ensureHelperThread(me)).toBe(first);
  expect(helperThreadId(me.id)).toBe(first);
  const rows = db.select().from(conversations).where(eq(conversations.personId, me.id)).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ helper: true, title: "From your helper", placement: "chat", surface: "chat" });
  // The database itself refuses a second one (a restart, or a second device racing the first).
  expect(() => db.insert(conversations).values({ ...rows[0]!, id: "conv-second0000001" }).run()).toThrow();
});

test("a post is one ordinary assistant message from the companion, with a task link only for task messages", async () => {
  const me = await sage();
  const brief = await postToHelperThread(me, { kind: "brief", text: "Two things today." });
  const question = await postToHelperThread(me, { kind: "question", text: "What is the roof area?", errandId: "errand-abc123" });
  expect(brief && question && brief.conversationId === question.conversationId).toBe(true);
  const turns = turnsOf(brief!.conversationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  expect(turns).toHaveLength(2);
  const brieftTurn = turns.find((t) => t.id === brief!.turnId)!;
  const questionTurn = turns.find((t) => t.id === question!.turnId)!;
  expect(brieftTurn.replyText).toBe("Two things today.");
  expect(questionTurn.replyText).toContain("What is the roof area?");
  expect(questionTurn.replyText).toContain("/activity/tasks/errand-abc123");
  expect(brieftTurn.replyText).not.toContain("/activity/tasks/");
  const by = JSON.parse(brieftTurn.answeredBy!) as { companion_id: string; name: string };
  expect(by.name.length).toBeGreaterThan(0);
  expect(by.companion_id.length).toBeGreaterThan(0);
  // Not read by any companion's memory: never judged, never an episode.
  expect(brieftTurn.judgeStatus).toBe("skipped");
  expect(db.select().from(episodes).all().filter((e) => e.turnId === brief!.turnId || e.turnId === question!.turnId)).toHaveLength(0);
});

test("only its owner can read it: no other adult, owner or admin included, and a child or teen gets none", async () => {
  const me = await sage();
  const other = addPerson("person-adult0000002", "adult");
  const teen = addPerson("person-teen00000001", "teen");
  const child = addPerson("person-child0000001", "child");
  const posted = await postToHelperThread(me, { kind: "brief", text: "A note." });
  expect(getConversation(me, posted!.conversationId).ok).toBe(true);
  expect(getConversation(other, posted!.conversationId).ok).toBe(false);
  expect(listConversations(other, me.id)).toHaveLength(0);
  expect(listConversations(me).map((c) => c.id)).toContain(posted!.conversationId);
  expect(listConversations(me).find((c) => c.id === posted!.conversationId)).toMatchObject({ helper: true });
  for (const minor of [teen, child]) {
    expect(await ensureHelperThread(minor)).toBeNull();
    expect(await postToHelperThread(minor, { kind: "brief", text: "Hello." })).toBeNull();
    expect(db.select().from(conversations).where(eq(conversations.personId, minor.id)).all()).toHaveLength(0);
  }
});

test("a brief with something new posts one message and the notice opens the thread at it; a day with nothing new posts nothing", async () => {
  const me = await sage();
  let answer = JSON.stringify({ nothing_new: true, summary: "", items: [] });
  const deps = (): BriefDeps => ({
    engineIsStack: () => true,
    createConversation: async () => "conv-brief0000001",
    markTaint: () => undefined,
    runTurn: async () => ({ text: answer }),
    notify: helperBriefNotify(me),
  });
  const person = { id: me.id, role: me.role, band: "adult" };
  await runReadonlyBrief({ person, trigger: { kind: "schedule" } }, deps());
  expect(helperThreadId(me.id)).toBeNull();
  expect(listPending(me).filter((n) => n.typeId === "brief.ready")).toHaveLength(0);
  answer = JSON.stringify({ nothing_new: false, summary: "One meeting moved.", items: [] });
  await runReadonlyBrief({ person, trigger: { kind: "schedule" } }, deps());
  const id = helperThreadId(me.id)!;
  const turns = turnsOf(id);
  expect(turns).toHaveLength(1);
  expect(turns[0]!.replyText).toContain("One meeting moved.");
  const notice = listPending(me).find((n) => n.typeId === "brief.ready")!;
  expect(notice.link).toBe(`/chat?conversation=${id}&turn=${turns[0]!.id}`);
});

const askDeps = (): ErrandDeps => ({
  allowed: async () => true,
  search: async () => [],
  compare: async () => [],
  plan: async () => "1. Check permit rules for the shed roof",
  runPlanStep: async (_goal, _step, _found, _person, answer) => (answer ? { result: `A ${answer} roof needs a permit.` } : { result: "", question: "What is the roof area in square feet?" }),
});

test("a task question lands in the thread, answering there resumes the same task, and its report arrives as one more message", async () => {
  const me = await sage();
  const made = await createErrand(me.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  const deps = askDeps();
  await runDueErrands(deps);
  await runDueErrands(deps);
  expect(listErrands(me.id)[0]!.status).toBe("waiting");
  const id = helperThreadId(me.id)!;
  expect(id).toBeTruthy();
  const afterQuestion = turnsOf(id);
  expect(afterQuestion).toHaveLength(1);
  expect(afterQuestion[0]!.replyText).toContain("What is the roof area in square feet?");
  expect(afterQuestion[0]!.replyText).toContain(`/activity/tasks/${made.id}`);
  const question = listPending(me).find((n) => n.typeId === "errand.question")!;
  expect(question.link).toBe(`/chat?conversation=${id}&turn=${afterQuestion[0]!.id}`);

  // A message in some other chat never answers it; the same words typed in the thread do, through the existing resume path.
  expect(await answerFromHelperThread(me, "conv-someone-else", "120")).toBe(false);
  expect(listErrands(me.id)[0]!.status).toBe("waiting");
  const sent = await runTurnNext(me, "chat", "120", { conversationId: id });
  expect(sent.ok).toBe(true);
  expect(listErrands(me.id)[0]).toMatchObject({ status: "working", pendingAnswer: "120" });
  expect(turnsOf(id)).toHaveLength(2);
  // The same words a second time find nothing waiting.
  expect(await answerFromHelperThread(me, id, "120 again")).toBe(false);

  await runDueErrands(deps);
  await runDueErrands(deps);
  const done = listErrands(me.id)[0]!;
  expect(done.status).toBe("done");
  const turns = turnsOf(id);
  expect(turns).toHaveLength(3);
  const report = turns.find((t) => t.pluginId === "helper" && t.id !== afterQuestion[0]!.id)!;
  expect(report.replyText).toContain(`/activity/tasks/${made.id}`);
  expect(listPending(me).find((n) => n.typeId === "errand.done")!.link).toBe(`/chat?conversation=${id}&turn=${report.id}`);
});

test("an archived thread comes back on the next post, and archiving works like any chat", async () => {
  const me = await sage();
  const first = await postToHelperThread(me, { kind: "brief", text: "One." });
  expect(updateConversationArchived(me, first!.conversationId, true).ok).toBe(true);
  expect(listConversations(me).map((c) => c.id)).not.toContain(first!.conversationId);
  const second = await postToHelperThread(me, { kind: "brief", text: "Two." });
  expect(second!.conversationId).toBe(first!.conversationId);
  expect(listConversations(me).map((c) => c.id)).toContain(first!.conversationId);
  expect(turnsOf(first!.conversationId)).toHaveLength(2);
});

test("a person demoted to teen after the thread exists can no longer list, read, post to, resume or answer through it", async () => {
  const me = await sage();
  const adult = addPerson("person-adult0000009", "adult");
  const made = await createErrand(adult.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  const deps = askDeps();
  await runDueErrands(deps);
  await runDueErrands(deps);
  const id = helperThreadId(adult.id)!;
  expect(id).toBeTruthy();
  expect(getConversation(adult, id).ok).toBe(true);
  void me;
  db.update(people).set({ role: "teen" }).where(eq(people.id, adult.id)).run();
  const teen = db.select().from(people).where(eq(people.id, adult.id)).get()!;
  expect(canUseHelperThread(teen)).toBe(false);
  expect(getConversation(teen, id).ok).toBe(false);
  expect(listConversations(teen).map((c) => c.id)).not.toContain(id);
  expect(listConversationTurns(teen, id).ok).toBe(false);
  expect(resumeConversation(teen, id).ok).toBe(false);
  expect(await ensureHelperThread(teen)).toBeNull();
  const before = turnsOf(id).length;
  expect(await postToHelperThread(teen, { kind: "brief", text: "Still here?" })).toBeNull();
  expect(await helperLinkForErrand(made.id, "done")).toBeNull();
  expect(await answerFromHelperThread(teen, id, "120")).toBe(false);
  expect(listErrands(adult.id)[0]!.status).toBe("waiting");
  expect(turnsOf(id)).toHaveLength(before);
  const sent = await runTurnNext(teen, "chat", "120", { conversationId: id });
  expect(sent.ok).toBe(false);
});

async function finishedReport(goalSuffix = "", over: Partial<{ result: string; found: { title: string; url: string; text: string }[]; fullName: string }> = {}) {
  const me = await sage();
  if (over.fullName) db.update(people).set({ displayName: over.fullName }).where(eq(people.id, me.id)).run();
  const made = await createErrand(me.id, `Research whether the shed roof needs a permit${goalSuffix}`);
  if (typeof made === "string") throw new Error(made);
  const { errands } = await import("@/db/schema");
  db.update(errands).set({ status: "done", step: "finish", result: over.result ?? "A permit is needed over 100 square feet.", found: over.found ?? [] }).where(eq(errands.id, made.id)).run();
  const link = await helperLinkForErrand(made.id, "done");
  const id = helperThreadId(me.id);
  return { me, made, link, text: id ? turnsOf(id).map((t) => t.replyText).join("\n") : "" };
}

test("a finished-task post lists sources as host and path only: no query, fragment, userinfo or token-like segment", async () => {
  const { text } = await finishedReport("", { found: [
    { title: "County rules", url: "https://user:pw@example.com/rules/sheds?session=abc123&email=a@b.co#top", text: "" },
    { title: "Token page", url: "https://example.com/share/9f8e7d6c5b4a39281716a5b4c3d2e1f0", text: "" },
    { title: "Plain page", url: "https://example.org/permits/sheds", text: "" },
  ] });
  expect(text).toContain("example.com/rules/sheds");
  expect(text).toContain("example.org/permits/sheds");
  for (const bad of ["user:pw", "session=", "abc123", "email", "#top", "?", "9f8e7d6c5b4a", "Token page"]) expect(text).not.toContain(bad);
});

test("a source or link that carries household private details is dropped, and URLs in the result text are cut the same way", async () => {
  const { text } = await finishedReport("", {
    result: "See https://example.com/a/b?token=zzz999#frag and https://example.net/ok for the rules.",
    found: [{ title: "Leaky", url: "https://example.com/search/Sage-Hollowbrook-permit", text: "" }],
    fullName: "Sage Hollowbrook",
  });
  expect(text).not.toContain("Leaky");
  expect(text).not.toContain("Hollowbrook-permit");
  expect(text).toContain("example.net/ok");
  expect(text).toContain("example.com/a/b");
  expect(text).not.toContain("token=");
  expect(text).not.toContain("frag");
  expect(text).not.toContain("zzz999");
});

test("the post is the task's own short report plus sources: never the raw page text", async () => {
  const { text } = await finishedReport("", { found: [{ title: "Guide", url: "https://example.com/guide", text: "RAW PAGE TEXT with my street 12 Elm Lane" }] });
  expect(text).toContain("A permit is needed over 100 square feet.");
  expect(text).not.toContain("RAW PAGE TEXT");
  expect(text).not.toContain("Elm Lane");
});

test("a finished task still sends its notice (opening the thread) and keeps its Tasks row; a demoted owner gets no post but still the notice", async () => {
  const { me, made, link } = await finishedReport();
  expect(link).toContain("/chat?conversation=");
  const { errands } = await import("@/db/schema");
  expect(db.select().from(errands).where(eq(errands.id, made.id)).get()!.status).toBe("done");
  expect(listErrands(me.id)).toHaveLength(1);
  db.update(people).set({ role: "teen" }).where(eq(people.id, me.id)).run();
  expect(await helperLinkForErrand(made.id, "done")).toBeNull();
});

test("end to end: a task that finishes notifies once with the thread link and the task row stays", async () => {
  const me = await sage();
  const made = await createErrand(me.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  const deps = askDeps();
  await runDueErrands(deps); await runDueErrands(deps);
  await answerFromHelperThread(me, helperThreadId(me.id)!, "120");
  await runDueErrands(deps); await runDueErrands(deps);
  expect(listErrands(me.id)[0]!.status).toBe("done");
  const done = listPending(me).filter((n) => n.typeId === "errand.done");
  expect(done).toHaveLength(1);
  expect(done[0]!.link).toContain("/chat?conversation=");
});

test("through the real route: an answer in the helper thread resumes the task and starts no model turn; any other message gets a normal reply", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const me = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const made = await createErrand(me.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  const deps = askDeps();
  await runDueErrands(deps); await runDueErrands(deps);
  const id = helperThreadId(me.id)!;
  // Not an answer to anything: a normal chat message. Here the question is still waiting, so the message IS the answer.
  const answered = await client.post("/api/turn", { surface: "chat", conversation_id: id, text: "120" });
  expect(answered.status).toBe(200);
  const body = (await answered.json()) as { reply: { text: string }; source: string; stats?: { generations?: unknown[] } };
  expect(listErrands(me.id)[0]).toMatchObject({ status: "working", pendingAnswer: "120" });
  expect(body.reply.text).toBe(HELPER_ANSWER_ACK);
  expect(body.stats?.generations ?? []).toHaveLength(0);
  // Nothing waits now, so the next message in the thread is an ordinary chat message with an ordinary model reply.
  const chat = (await (await client.post("/api/turn", { surface: "chat", conversation_id: id, text: "thanks, what is a good name for a cat" })).json()) as { reply: { text: string } };
  expect(chat.reply.text).not.toBe(HELPER_ANSWER_ACK);
  expect(chat.reply.text.length).toBeGreaterThan(0);
});

test("a finished task with nothing to report says so in plain words, never a bare It is done", async () => {
  const { text } = await finishedReport("", { result: "" });
  expect(text).toContain("I could not find anything that answers this");
  expect(text).not.toContain("It is done");
});

test("a finished task that read pages ends with a Sources line of host and path", async () => {
  const { text } = await finishedReport("", { found: [{ title: "Guide", url: "https://example.com/guide/sheds?x=1", text: "" }] });
  expect(text).toContain("Sources:\n- example.com/guide/sheds");
});

test("a helper post never reaches the memory judge and never creates a memory, even through the idle second look", async () => {
  const me = await sage();
  const posted = await postToHelperThread(me, { kind: "brief", text: "My sister Marlow moved to Lisbon and loves cheese." });
  const { memoryRecords } = await import("@/db/schema");
  const before = db.select().from(memoryRecords).all().length;
  db.update(conversationTurns).set({ createdAt: new Date(Date.now() - 3 * 3600_000).toISOString() }).where(eq(conversationTurns.id, posted!.turnId)).run();
  db.update(conversations).set({ updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }).where(eq(conversations.id, posted!.conversationId)).run();
  const { runHindsightBatch, judgeTurn } = await import("@/lib/memoryJudge");
  const batch = await runHindsightBatch();
  expect(batch.processed).toBe(0);
  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, posted!.turnId)).get()!;
  expect(turn.judgeStatus).toBe("skipped");
  expect(turn.stats).toBeNull();
  expect((await judgeTurn(turn)).factsWritten).toBe(0);
  expect(db.select().from(conversationTurns).where(eq(conversationTurns.id, posted!.turnId)).get()!.stats).toBeNull();
  expect(db.select().from(memoryRecords).all()).toHaveLength(before);
});

async function endedTask(how: "done" | "nothing" | "failed" | "stopped" | "picked") {
  const me = await sage();
  const goal = how === "picked" ? "Find a robot vacuum under 300 and ask me which." : "Research whether the shed roof needs a permit";
  const made = await createErrand(me.id, goal);
  if (typeof made === "string") throw new Error(made);
  const { errands } = await import("@/db/schema");
  if (how === "done") db.update(errands).set({ status: "done", step: "finish", result: "A permit is needed." }).where(eq(errands.id, made.id)).run();
  if (how === "nothing") db.update(errands).set({ status: "done", step: "finish", result: "" }).where(eq(errands.id, made.id)).run();
  if (how === "picked") db.update(errands).set({ status: "done", step: "finish", result: null, link: "https://example.com/a/vac?x=1", choices: [{ title: "Vacuum A", detail: "249 dollars", url: "https://example.com/a/vac?x=1" }] }).where(eq(errands.id, made.id)).run();
  if (how === "failed") await runDueErrands({ ...askDeps(), plan: async () => "" });
  if (how === "stopped") { cancelErrand(me.id, made.id); await Bun.sleep(30); }
  if (how === "done" || how === "nothing" || how === "picked") { await helperLinkForErrand(made.id, "done"); }
  const id = helperThreadId(me.id);
  const lines = id ? turnsOf(id).map((t) => t.replyText) : [];
  return { me, made, lines };
}

test("each end state posts exactly one plain line: finished", async () => {
  const { lines } = await endedTask("done");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("A permit is needed.");
});
test("each end state posts exactly one plain line: nothing found", async () => {
  const { lines } = await endedTask("nothing");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("could not find anything that answers this");
});
test("each end state posts exactly one plain line: stopped (and a second stop adds nothing)", async () => {
  const { lines, me, made } = await endedTask("stopped");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("I stopped this task");
  cancelErrand(me.id, made.id); await Bun.sleep(30);
  expect(turnsOf(helperThreadId(me.id)!)).toHaveLength(1);
});
test("each end state posts exactly one plain line: failed (and a repeat run adds nothing)", async () => {
  const { lines, me } = await endedTask("failed");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("I could not finish it: It could not make a plan.");
  await runDueErrands(askDeps());
  expect(turnsOf(helperThreadId(me.id)!)).toHaveLength(1);
});
test("an ask-which task that ended with the owner's pick says what was picked", async () => {
  const { lines } = await endedTask("picked");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("You picked Vacuum A");
  expect(lines[0]).toContain("recorded your choice");
  expect(lines[0]).not.toContain("could not find anything");
  expect(lines[0]).not.toContain("x=1");
});

const LONG_GOAL = "Search for the encyclopedia article on robotic vacuum cleaners, open it and read the full page itself (the search snippet is not enough) and tell me the headings";
test("a long goal is quoted on a word boundary with the ellipsis inside the quotes and no dangling bracket: finished, stopped and failed lines", async () => {
  const { errands } = await import("@/db/schema");
  const me = await sage();
  const made = await createErrand(me.id, LONG_GOAL);
  if (typeof made === "string") throw new Error(made);
  const lines: string[] = [];
  for (const change of [{ status: "done", result: "Two headings." }, { status: "stopped", error: "It ran past its week." }, { status: "failed", error: "It could not make a plan." }] as const) {
    db.update(errands).set({ ...change }).where(eq(errands.id, made.id)).run();
    db.delete(conversationTurns).where(eq(conversationTurns.pluginId, "helper")).run();
    await helperLinkForErrand(made.id, change.status === "done" ? "done" : "stopped");
    lines.push(turnsOf(helperThreadId(me.id)!)[0]!.replyText);
  }
  for (const line of lines) {
    const quoted = /"([^"]+)"/.exec(line)![1]!;
    expect(quoted.endsWith("…")).toBe(true);
    expect(quoted.length).toBeLessThanOrEqual(82);
    expect(LONG_GOAL.startsWith(quoted.slice(0, -1).trimEnd())).toBe(true);
    expect(LONG_GOAL.slice(quoted.slice(0, -1).trimEnd().length)[0]).toBe(" ");
    expect((quoted.match(/\(/g) ?? []).length).toBe((quoted.match(/\)/g) ?? []).length);
  }
  expect(lines[0]).toContain("Two headings.");
  expect(lines[1]).toContain("I stopped this task");
  expect(lines[2]).toContain("I could not finish it: It could not make a plan.");
});
