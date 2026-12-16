// W2-B: the session view carries the person's own companion as its speaker (name and voice), so the Code app speaks as the companion.
import { afterEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { conversationPersona } from "@/lib/turnMachine/turnNext";
import { TestClient } from "./client";
import { ENV, settled, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: PersonRow;
async function fresh() {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => rig?.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };

describe("the session view speaks as the companion", () => {
  test("the view carries the default companion name", async () => {
    await fresh();
    const s = await make();
    const res = await client.get(`/api/code/sessions/${s.id}`);
    expect(res.status).toBe(200);
    const view = (await res.json()) as { speaker: { name: string; voice_id: string | null } };
    const persona = conversationPersona(actor, null);
    expect(view.speaker.name).toBe(persona.display_name);
    expect(typeof view.speaker.name).toBe("string");
    expect(view.speaker.voice_id === null || typeof view.speaker.voice_id === "string").toBe(true);
  });
  test("another person's session is 404", async () => {
    await fresh();
    const s = await make();
    const created = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "whatever123" });
    expect(created.status).toBe(201);
    const nova = new TestClient();
    await nova.post("/api/auth/verify-secret", { personId: ((await created.json()) as { id: string }).id, secret: "whatever123" });
    const res = await nova.get(`/api/code/sessions/${s.id}`);
    expect(res.status).toBe(404);
    await settled();
  });
});