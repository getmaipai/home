// Anyone who asks may be told a family member's birthday (month and day only), and a chain of family links reaches it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createEntity } from "@/lib/entities";
import { familyBirthdaysLine } from "@/lib/familyBirthdays";
import { createRelationship } from "@/lib/relationships";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetThrottleForTests(); __resetRateLimiterForTests(); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const now = new Date().toISOString();
function add(id: string, name: string, role: string, birthdate: string | null) {
  db.insert(people).values({ id, displayName: name, role, birthdate, avatarSeed: id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}

async function household() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const nadia = add("person-nadiat01", "Nadia", "adult", "1990-06-02");
  const oliver = add("person-olivert01", "Oliver", "child", "2016-03-05");
  const guest = add("person-guestt01", "Marlow", "guest", "1985-09-09");
  const entity = (p: { id: string; displayName: string }) => { const r = createEntity(owner, { kind: "person", name: p.displayName, account_person_id: p.id }); expect(r.error).toBeUndefined(); return r.value!.id; };
  const made = createRelationship(owner, { type: "sibling_of", from_id: entity(nadia), to_id: entity(oliver), source: "stated", stated_by_person_id: owner.id, scope: "household", called: "brother" });
  expect(made.ok).toBe(true);
  return { owner, guest };
}

async function promptFor(actor: typeof people.$inferSelect, text: string): Promise<string> {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const seen: ChatCompletionRequest[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    expect((await runTurnNext(actor, "chat", text)).ok).toBe(true);
    return JSON.stringify(seen.map((r) => r.messages));
  } finally { await stub.stop(); delete process.env.MAIPAI_LLAMA_SERVER_URL; __resetLlmSupervisorForTests(); }
}

describe("family birthdays", () => {
  test("a guest asking gets the month and day, no family link, never a year or a guest's own day (plan P51)", async () => {
    const { guest } = await household();
    const prompt = await promptFor(guest, "When is Nadia's brother's birthday?");
    expect(prompt).toContain("Oliver: March 5");
    expect(prompt).toContain("Nadia: June 2");
    expect(prompt).not.toContain("Oliver is Nadia");
    expect(prompt).not.toContain("Family links");
    expect(prompt).not.toContain("2016");
    expect(prompt).not.toContain("1990");
    expect(prompt).not.toContain("September 9");
  });

  test("a recognized household member gets the family link; an unrecognized speaker gets days only (plan P51)", async () => {
    const { owner } = await household();
    expect(familyBirthdaysLine(owner, true)).toContain("Oliver is Nadia's brother");
    const unknown = familyBirthdaysLine(owner, false)!;
    expect(unknown).toContain("Oliver: March 5");
    expect(unknown).not.toContain("Family links");
  });

  test("with no birthday saved, nothing is added (plan P51)", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    expect(await promptFor(owner, "When is my birthday?")).not.toContain("Family birthdays");
  });
});
