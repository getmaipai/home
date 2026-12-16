// W1-D (C5): the session view carries the person's own waiting words, beside the existing ids. Written first; fails until `queued` exists.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient;
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(db.select().from(people).where(eq(people.displayName, "Sage")).get()).toBeTruthy();
});
afterEach(() => rig.restore());

describe("the waiting messages in the session view", () => {
  test("`queued` holds each waiting message's id and the person's own words; `queued_messages` still lists the ids", async () => {
    const res = await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    const s = (await res.json()) as { id: string };
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" }); await settled();
    const q1 = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "then rename the file" })).json()) as { queued_message_id: string };
    const q2 = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "and run the tests" })).json()) as { queued_message_id: string };
    const view = (await (await client.get(`/api/code/sessions/${s.id}`)).json()) as { queued: { id: string; text: string }[]; queued_messages: string[] };
    expect(view.queued).toEqual([{ id: q1.queued_message_id, text: "then rename the file" }, { id: q2.queued_message_id, text: "and run the tests" }]);
    expect(view.queued_messages).toEqual([q1.queued_message_id, q2.queued_message_id]);
  });
});
