import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, people, scheduledJobs } from "@/db/schema";
import { createChatFolder } from "@/lib/chatFolders";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import type { PersonRow } from "@/types";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

beforeEach(() => resetDb());

async function setup() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorsebattery" });
  await owner.post("/api/people", { displayName: "Riley", role: "adult", secret: "0000" });
  const rows = db.select().from(people).all();
  return { sage: rows.find((r) => r.displayName === "Sage")! as PersonRow, riley: rows.find((r) => r.displayName === "Riley")! as PersonRow };
}

test("the result chat of a task that names a project carries the project id", async () => {
  const { sage } = await setup();
  const folder = createChatFolder(sage, { name: "Mornings" } as never);
  if (!folder.ok) throw new Error(folder.error);
  const made = createTurnSchedule({ person: { id: sage.id, role: sage.role }, text: "Summarize my day.", time: "16:00", days: [], folderId: folder.value.id });
  expect(made.ok).toBe(true);
  const job = db.select().from(scheduledJobs).all().find((r) => r.job === "schedules.device.fire")!;
  let seen: string | undefined;
  const runTurn = (async (_p: unknown, _s: unknown, _t: unknown, opts: { conversationId?: string }) => {
    seen = opts.conversationId;
    return { ok: true, kind: "immediate", value: { turn_id: "turn-x", conversation_id: opts.conversationId, reply: { text: "" } } } as unknown as TurnImmediateResult;
  }) as never;
  await fireHubTurnTask(job, { allowsBackground: () => true, runTurn });
  expect(seen).toBeTruthy();
  expect(db.select().from(conversations).where(eq(conversations.id, seen!)).get()?.folderId).toBe(folder.value.id);
});

test("a project that is not the person's own is refused, and so is one that is gone", async () => {
  const { sage, riley } = await setup();
  const theirs = createChatFolder(riley, { name: "Riley's" } as never);
  if (!theirs.ok) throw new Error(theirs.error);
  const refused = createTurnSchedule({ person: { id: sage.id, role: sage.role }, text: "x", time: "16:00", days: [], folderId: theirs.value.id });
  expect(refused.ok).toBe(false);
  const missing = createTurnSchedule({ person: { id: sage.id, role: sage.role }, text: "x", time: "16:00", days: [], folderId: "folder-nonexistent1" });
  expect(missing.ok).toBe(false);
});
