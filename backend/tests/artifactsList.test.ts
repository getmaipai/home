import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { conversationTurns, people, scheduledJobs } from "@/db/schema";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { eq } from "drizzle-orm";
import { errands } from "@/db/schema";
import { createErrand } from "@/lib/errands/errand";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

beforeEach(() => resetDb());

async function twoPeople() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorsebattery" });
  const made = await owner.post("/api/people", { displayName: "Riley", role: "adult", secret: "0000" });
  const riley = (await made.json()) as { id: string };
  const rows = db.select().from(people).all();
  return { owner, sage: rows.find((r) => r.displayName === "Sage")!, riley: rows.find((r) => r.id === riley.id)! };
}

// A fake turn that writes into a real chat, so the artifact's foreign keys hold.
function fakeTurn(personRow: typeof people.$inferSelect) {
  return async () => {
    const conv = resolveOrCreateConversation(personRow as never, "chat");
    if (!conv.ok) throw new Error(conv.error);
    const turnId = newConversationTurnId();
    db.insert(conversationTurns).values({ id: turnId, personId: personRow.id, surface: "chat", conversationId: conv.value.id, userText: "q", replyText: "Water helps you wake up.", source: "model", safetyAction: "allow", createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
    return { ok: true, kind: "immediate", value: { turn_id: turnId, conversation_id: conv.value.id, reply: { text: "Water helps you wake up." } } } as unknown as TurnImmediateResult;
  };
}

test("a finished scheduled turn yields one listed result, and another person's is absent", async () => {
  const { owner, sage, riley } = await twoPeople();
  const made = createTurnSchedule({ person: { id: sage.id, role: sage.role }, text: "Why drink water in the morning?", time: "16:00", days: [] });
  expect(made.ok).toBe(true);
  const job = db.select().from(scheduledJobs).all().find((r) => r.job === "schedules.device.fire")!;
  await fireHubTurnTask(job, { allowsBackground: () => true, runTurn: fakeTurn(sage) });
  const mine = (await (await owner.get("/api/artifacts")).json()) as { items: { title: string; origin: string }[] };
  expect(mine.items).toHaveLength(1);
  expect(mine.items[0]).toMatchObject({ title: "Why drink water in the morning?", origin: "task" });
  const other = new TestClient();
  await other.post("/api/auth/verify-secret", { personId: riley.id, secret: "0000" });
  expect(((await (await other.get("/api/artifacts")).json()) as { items: unknown[] }).items).toHaveLength(0);
});

test("a finished errand is listed from its own record and an open one is not", async () => {
  const { owner, sage } = await twoPeople();
  const done = await createErrand(sage.id, "Find a good travel kettle");
  const open = await createErrand(sage.id, "Find a quiet fan");
  if (done === "refused" || done === "full" || open === "refused" || open === "full") throw new Error("errand not started");
  db.update(errands).set({ status: "done" }).where(eq(errands.id, done.id)).run();
  const body = (await (await owner.get("/api/artifacts")).json()) as { items: { id: string; origin: string; open: { errand_id?: string } }[] };
  expect(body.items.map((i) => i.id)).toEqual([done.id]);
  expect(body.items[0]).toMatchObject({ origin: "errand", open: { errand_id: done.id } });
});
