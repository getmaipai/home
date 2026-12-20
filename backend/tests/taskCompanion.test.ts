import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, memoryRecords, people, scheduledJobs, scheduledTasks } from "@/db/schema";
import { createChatFolder } from "@/lib/chatFolders";
import { createConversation, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { HUB_FIRE_JOB, fireHubTurnTask } from "@/lib/schedules/executor";
import { topicMessagesForId } from "@/lib/topicPrompt";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

// bun runs every test file of one `bun test` in ONE process, so this file's
// own module mock of @/lib/llm was the next file's starting state: the
// errand test below replaced the whole module with an export map holding
// only completeBackground(), and conversationTitleLeave.test.ts (plus the
// conversation-summary tests) then titled chats through that stub instead of
// the real Stack-backed model calls. Held here and put back after every test.
const realLlm = await import("@/lib/llm");
const originalCompleteBackground = realLlm.completeBackground;
// One module registration for the whole file, so every importer (including
// conversationTitle.ts, loaded through reset-db.ts) keeps one stable namespace
// and the errand test only swaps which implementation completeBackground() runs.
// One seam object every importer reads through, so this file can swap which
// implementation completeBackground() runs without replacing the module.
const llmSeams = { completeBackground: originalCompleteBackground };
mock.module("@/lib/llm", () => ({
  ...realLlm,
  completeBackground: (...args: Parameters<typeof realLlm.completeBackground>) => llmSeams.completeBackground(...args),
}));

beforeEach(() => resetDb());

afterEach(() => {
  // Nothing this file installs survives into the next file's first test.
  llmSeams.completeBackground = originalCompleteBackground;
});

test("stores and returns the companion on tasks, errands and watches", async () => {
    // Added first so the contract fails against the current stores.
    const { createTurnSchedule } = await import("@/lib/schedules/turnSchedules");
    const { createErrand } = await import("@/lib/errands/errand");
    const { createWatch } = await import("@/lib/priceWatch/watch");
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const task = createTurnSchedule({ person, text: "say hi", onceAt: new Date(Date.now() + 60_000).toISOString(), companionId: "default" });
    const errand = await createErrand(person.id!, "find a kettle", "default");
    const watch = await createWatch(person.id!, { url: "https://example.com", below: 50 }, async () => "<html>USD 20</html>", "default");
    expect(task.ok && task.task.companion_id).toBe("default");
    expect(errand !== "full" && errand !== "refused" && errand.companionId).toBe("default");
    expect(watch !== "full" && watch !== "refused" && watch.companionId).toBe("default");
    expect(db).toBeDefined();
});


test("a scheduled turn runs in the saved companion conversation, not the latest chat", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const other = createConversation(person, { companionId: "default" });
  expect(other.ok).toBe(true);
  const taskId = "task-companion-test";
  const now = new Date();
  db.insert(scheduledTasks).values({ id: taskId, person: person.id, kind: "turn", executor: "hub", onceAt: now.toISOString(), time: null, days: null, zone: "UTC", what: JSON.stringify({ text: "hello" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "app", createdAt: now.toISOString(), updatedAt: now.toISOString(), hlc: "1:0:test", deletedAt: null, folderId: null, companionId: "default" }).run();
  const jobId = "job-companion-test";
  db.insert(scheduledJobs).values({ id: jobId, kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: person.id, inputs: JSON.stringify({ taskId }), when: now.toISOString(), recurring: false, nextRunAt: now.toISOString(), status: "pending", createdAt: now.toISOString() }).run();
  // Latest open chat belongs to another companion.
  db.update(conversations).set({ companionId: "sage" }).where(eq(conversations.id, other.ok ? other.value.id : "")).run();
  let captured: { backgroundCompanionId?: string | null; conversationId?: string } = {};
  await fireHubTurnTask(db.select().from(scheduledJobs).where(eq(scheduledJobs.id, jobId)).get()!, { now: () => now, allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => { captured = opts; return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; } });
  expect(captured.backgroundCompanionId).toBe("default");
  expect(captured.conversationId).toBeUndefined();
  const resolved = resolveOrCreateConversation(person, "chat", undefined, { companionId: "default" });
  expect(resolved.ok && resolved.value.companion_id).toBe("default");
});

test("a legacy scheduled turn with no companion uses the current companion", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const now = new Date();
  db.insert(scheduledTasks).values({ id: "task-legacy-companion", person: person.id, kind: "turn", executor: "hub", onceAt: now.toISOString(), time: null, days: null, zone: "UTC", what: JSON.stringify({ text: "hello" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "app", createdAt: now.toISOString(), updatedAt: now.toISOString(), hlc: "1:0:test", deletedAt: null, folderId: null, companionId: null }).run();
  const job = { id: "job-legacy-companion", kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: person.id, inputs: JSON.stringify({ taskId: "task-legacy-companion" }), when: now.toISOString(), recurring: false, nextRunAt: now.toISOString(), status: "pending", createdAt: now.toISOString() };
  let captured: { backgroundCompanionId?: string | null } = {};
  await fireHubTurnTask(job as never, { now: () => now, allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => { captured = opts; return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; } });
  expect(captured.backgroundCompanionId).toBeUndefined();
});

test("a folder scheduled turn ignores a removed companion", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const now = new Date();
  db.insert(scheduledTasks).values({ id: "task-removed-companion", person: person.id, kind: "turn", executor: "hub", onceAt: now.toISOString(), time: null, days: null, zone: "UTC", what: JSON.stringify({ text: "hello" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "app", createdAt: now.toISOString(), updatedAt: now.toISOString(), hlc: "1:0:test", deletedAt: null, folderId: "folder-missing", companionId: "companion-removed" }).run();
  const job = { id: "job-removed-companion", kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: person.id, inputs: JSON.stringify({ taskId: "task-removed-companion" }), when: now.toISOString(), recurring: false, nextRunAt: now.toISOString(), status: "pending", createdAt: now.toISOString() };
  let folderCompanion: string | null | undefined;
  let captured: { backgroundCompanionId?: string | null } = {};
  // Missing folder means no chat is created, but the task still reaches the turn runner.
  await fireHubTurnTask(job as never, { now: () => now, allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => { folderCompanion = opts.conversationId; captured = opts; return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; } });
  expect(folderCompanion).toBeUndefined();
  expect(captured.backgroundCompanionId).toBeNull();
});

test("a legacy folder task uses the current companion in its folder conversation", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const { currentCompanionId } = await import("@/lib/companionsApp");
  const expectedCompanion = currentCompanionId(person);
  const now = new Date();
  const folder = createChatFolder(person, { name: "Project" } as never);
  if (!folder.ok) throw new Error(folder.error);
  const folderId = folder.value.id;
  const taskId = "task-current-folder-companion";
  db.insert(scheduledTasks).values({ id: taskId, person: person.id, kind: "turn", executor: "hub", onceAt: now.toISOString(), time: null, days: null, zone: "UTC", what: JSON.stringify({ text: "hello" }), enabled: true, state: "active", pausedReason: null, externalRef: null, grantSnapshot: "[]", deliverOn: null, provenance: "app", createdAt: now.toISOString(), updatedAt: now.toISOString(), hlc: "1:0:test", deletedAt: null, folderId, companionId: null }).run();
  const job = { id: "job-current-folder-companion", kind: "core", packageId: "core", job: HUB_FIRE_JOB, personId: person.id, inputs: JSON.stringify({ taskId }), when: now.toISOString(), recurring: false, nextRunAt: now.toISOString(), status: "pending", createdAt: now.toISOString() };
  let captured: { backgroundCompanionId?: string | null; conversationId?: string } = {};
  await fireHubTurnTask(job as never, { now: () => now, allowsBackground: () => true, runTurn: async (_p, _s, _t, opts) => { captured = opts; return { ok: true, kind: "immediate", value: {} } as unknown as TurnImmediateResult; } });
  expect(captured.conversationId).toBeDefined();
  const conversation = db.select().from(conversations).where(eq(conversations.id, captured.conversationId!)).get();
  expect(conversation?.folderId).toBe(folderId);
  expect(conversation?.companionId).toBe(expectedCompanion);
});

test("errand prompt uses only its companion persona and companion plus shared memories", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const now = new Date().toISOString();
  for (const [index, scope, companionId, text] of [
    [1, "companion", "default", "A memory token"],
    [2, "household", null, "Shared memory token"],
    [3, "companion", "sage", "B memory token"],
  ] as const) db.insert(memoryRecords).values({ id: `mem${index}-abcdef`, recordKind: "memory", text, category: "fact", tier: "durable", status: "active", scope, person: null, companionId, subjectId: null, source: "test", importance: 0.9, pinned: true, sensitive: false, childDisclosure: "child_ok", uses: 0, createdAt: now, lastUsedAt: now, validFrom: null, validTo: null, expiredAt: null, supersededBy: null, embeddingSpace: null, hlc: `${Date.now()}:0:testfix`, deletedAt: null }).run();
  const { realDeps } = await import("@/lib/errands/errand");
  const seen: string[] = [];
  llmSeams.completeBackground = async (_messages: Array<{ content: unknown }>) => {
    seen.push(_messages.map((message) => String(message.content)).join("\n"));
    return { ok: true, text: JSON.stringify({ choices: [] }) } as never;
  };
  await realDeps.compare("find a kettle", [], person.id, "default");
  expect(seen[0]).toContain("Pick up to three results that best meet the person's goal.");
  expect(seen[0]).toContain("A memory token");
  expect(seen[0]).toContain("Shared memory token");
  expect(seen[0]).not.toContain("B memory token");
});
