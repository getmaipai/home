import { expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { createConversation, setPendingAsk, takePendingAsk } from "@/lib/conversationHistory";

test("two concurrent card claims allow the action exactly once", () => {
  resetDb();
  const now = new Date().toISOString();
  const actor = db.insert(people).values({ id: "person-answers", displayName: "Owner", role: "owner", avatarSeed: "owner", source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).returning().get()!;
  const created = createConversation(actor, { surface: "chat" });
  if (!created.ok) throw new Error(created.error);
  setPendingAsk(created.value.id, { kind: "confirm", prompt: "Proceed?", packageId: "test", args: {}, turnId: "approval-turn", actorId: actor.id, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  let actions = 0;
  const answers = [0, 1].map(() => { if (takePendingAsk(created.value.id, "approval-turn")) actions++; });
  void Promise.all(answers);
  expect(actions).toBe(1);
});
