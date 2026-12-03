import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { kidUsage, people as peopleTable } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { markKidWithheld } from "@/lib/pictures/lane";
import { __setChildSafetyRunnerForTests } from "@/lib/pictures/laneGate";
import { getPictureJob, startPictureJob } from "@/lib/pictures/jobs";
import { __setPictureStatusForTests, readyStatusForTests } from "@/lib/pictures/ready";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { installFakeImageStack, until, type FakeImageStack } from "./pictureFixture";
import { resetDb } from "./reset-db";

let fake: FakeImageStack;

function asRole(id: string, role: "child"): PersonRow {
  db.update(peopleTable).set({ role }).where(eq(peopleTable.id, id)).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, id)).get()!;
}

beforeEach(() => {
  resetDb();
  fake = installFakeImageStack();
  __setPictureStatusForTests(readyStatusForTests());
  __setChildSafetyRunnerForTests(async () => [{ ok: true, verdict: { is_cartoon: true, looks_like_photo: false, brand_or_licensed_character: false, violent_or_scary: false, sexual_or_romantic: false, weapons_drugs_or_alcohol: false, confidence: 1 } }]);
});

afterEach(() => {
  fake.restore();
  __setPictureStatusForTests(undefined);
  __setChildSafetyRunnerForTests(null);
});

test("a child's variation attaches its ledger row to the new job", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(peopleTable).where(eq(peopleTable.displayName, "Sage")).get()!;
  asRole(owner.id, "child");
  invalidateSessionCacheForPerson(owner.id);
  const child = db.select().from(peopleTable).where(eq(peopleTable.id, owner.id)).get()!;
  const conversation = (await import("@/lib/conversationHistory")).resolveOrCreateConversation(child, "chat", undefined, {});
  if (!conversation.ok) throw new Error("no conversation");
  const source = await startPictureJob({ actor: child, conversationId: conversation.value.id, turnId: "turn-kid1", temporary: true, kind: "generate", prompt: "a red fox", body: { prompt: "a red fox", size: "1024x1024", n: 1, audience: "all-ages" } });
  await until(() => getPictureJob(child, source.id)?.state === "done");

  const response = await client.post(`/api/pictures/jobs/${source.id}/variation`);
  expect(response.status).toBe(200);
  const rows = db.select().from(kidUsage).where(eq(kidUsage.personId, child.id)).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.kind).toBe("picture");
  expect(rows[0]!.ref).toEqual(expect.any(String));
  const variation = getPictureJob(child, rows[0]!.ref!);
  expect(variation).toBeDefined();
  expect(variation!.id).not.toBe(source.id);
  markKidWithheld(rows[0]!.ref!);
  expect(db.select().from(kidUsage).where(eq(kidUsage.id, rows[0]!.id)).get()!.outcome).toBe("withheld");
}, 15_000);
