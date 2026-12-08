import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, conversationTurns, conversations } from "@/db/schema";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { getPictureJob, startPictureJob, __resetPictureJobsForTests, __setPicturePollMsForTests, __setPictureTurnWaitForTests } from "@/lib/pictures/jobs";
import { insertProvisionalTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { resetDb } from "./reset-db";
import { installFakeImageStack, until, type FakeImageStack } from "./pictureFixture";
import { owner } from "./support/testAuth";
import type { PersonRow } from "@/types";

let actor: PersonRow;
let fake: FakeImageStack;
const waitDone = async (jobId: string) => until(() => getPictureJob(actor, jobId)?.state === "done", 2_000);

beforeEach(async () => {
  resetDb();
  __resetPictureJobsForTests();
  __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { people_count: 0, apparent_min_age_estimate: null, label: "none" as const, is_nude_or_sexual: false, confidence: 1 } })));
  fake = installFakeImageStack({ pollsToFinish: 1 });
  actor = (await owner()).row;
});

afterEach(() => {
  fake.restore();
  __resetPictureJobsForTests();
  __setPictureTurnWaitForTests(null);
  __setPicturePollMsForTests(null);
});

test("an edit job keeps the method it was started with", async () => {
  const job = await startPictureJob({ actor, conversationId: null, turnId: null, temporary: true, kind: "edit", prompt: "x", body: { prompt: "x", audience: "all-ages" }, edit: { sourceId: "src-1", label: "x", method: "tool" }, local: async () => { throw new Error("stop"); } });
  expect(job.request.edit?.method).toBe("tool");
});

test("a failed turn is not waited for", async () => {
  __setPictureTurnWaitForTests(5_000);
  __setPicturePollMsForTests(20);
  const conv = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conv.ok) throw new Error("no conversation");
  const turnId = "turn-failed1";
  insertProvisionalTurn(actor, "chat", conv.value.id, turnId, "make a boat");
  db.update(conversationTurns).set({ status: "failed" }).where(eq(conversationTurns.id, turnId)).run();
  const job = await startPictureJob({ actor, conversationId: conv.value.id, turnId, temporary: false, kind: "generate", prompt: "a paper boat", body: { prompt: "a paper boat", audience: "all-ages" } });
  await waitDone(job.id);
  const file = db.select().from(attachments).where(eq(attachments.id, getPictureJob(actor, job.id)!.files[0]!.id)).get()!;
  expect(file.provenance).toContain("pendingTurnId");
});

test("a deleted conversation is not waited for", async () => {
  __setPictureTurnWaitForTests(5_000);
  __setPicturePollMsForTests(20);
  const conv = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conv.ok) throw new Error("no conversation");
  db.update(conversations).set({ status: "deleted" }).where(eq(conversations.id, conv.value.id)).run();
  const job = await startPictureJob({ actor, conversationId: conv.value.id, turnId: "turn-deleted1", temporary: false, kind: "generate", prompt: "a paper boat", body: { prompt: "a paper boat", audience: "all-ages" } });
  await waitDone(job.id);
  const file = db.select().from(attachments).where(eq(attachments.id, getPictureJob(actor, job.id)!.files[0]!.id)).get()!;
  expect(file.provenance).toContain("pendingTurnId");
});

test("a running turn is still waited for", async () => {
  __setPictureTurnWaitForTests(5_000);
  __setPicturePollMsForTests(20);
  const conv = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conv.ok) throw new Error("no conversation");
  const turnId = "turn-running1";
  insertProvisionalTurn(actor, "chat", conv.value.id, turnId, "make a boat");
  const job = await startPictureJob({ actor, conversationId: conv.value.id, turnId, temporary: false, kind: "generate", prompt: "a paper boat", body: { prompt: "a paper boat", audience: "all-ages" } });
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(getPictureJob(actor, job.id)?.state).not.toBe("done");
  db.update(conversationTurns).set({ status: "done" }).where(eq(conversationTurns.id, turnId)).run();
  await waitDone(job.id);
  const file = db.select().from(attachments).where(eq(attachments.id, getPictureJob(actor, job.id)!.files[0]!.id)).get()!;
  expect(file.turnId).toBe(turnId);
  expect(file.provenance).not.toContain("pendingTurnId");
});

test("a failing follow-on callback is logged by job id and error class only", async () => {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const job = await startPictureJob({ actor, conversationId: null, turnId: null, temporary: false, kind: "generate", prompt: "a paper boat", body: { prompt: "a paper boat", audience: "all-ages" }, onDone: async () => { throw new TypeError("SECRET words from the prompt"); } });
    await waitDone(job.id);
    // Under load (the watcher runs this beside the whole suite) the callback can log after two seconds, and other jobs of the same file
    // may log too: wait longer, and count only the lines that name this job.
    const mine = () => spy.mock.calls.filter((call) => call.join(" ").includes(job.id));
    await until(() => mine().length > 0, 15_000);
    expect(mine()).toHaveLength(1);
    const args = mine()[0]!.join(" ");
    expect(args).toContain(job.id);
    expect(args).toContain("TypeError");
    expect(args).not.toContain("SECRET");
    expect(args).not.toContain("a paper boat");
  } finally { spy.mockRestore(); }
});
