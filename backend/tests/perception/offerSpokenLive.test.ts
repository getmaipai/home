// PERCEPT-61: a robot that woke for an offer says the offer's plain line at the start of its Home session, and the person's next words
// answer that offer (the turn gets ask_answer with the offer id; the words decide). Real duplex session and deps; only the voice engine is a stand-in.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotOffers } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { createRobotOffer } from "@/lib/robotOffers";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type DuplexDeps, type DuplexMessage } from "@/lib/duplexSession";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

async function setup() {
  const { TestClient } = await import("../client");
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Pip");
  const offer = createRobotOffer({ personId: actor.id, tier: 1, text: "A dog is barking.", nonPersonalLine: "I have something for you.", provenance: "notice:sound" });
  db.update(robotOffers).set({ state: "sent", deviceId, sentAt: new Date().toISOString() }).where(eq(robotOffers.id, offer.id)).run();
  return { actor, deviceId, offer };
}

function rig(actor: PersonRow, deviceId: string) {
  const spoken: string[] = [];
  const turns: unknown[][] = [];
  const base = makeDuplexDeps(actor, ((...args: unknown[]) => {
    turns.push(args);
    return Promise.resolve({ ok: true, kind: "immediate", value: { reply: { text: "A dog is barking." }, conversation_id: "c" } });
  }) as never, deviceId, (async (text: string) => { spoken.push(text); return { ok: false } as never; }) as never, { judge: async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none", continues_exchange: "yes" }) });
  let finals: string[] = [];
  const deps: DuplexDeps = { ...base, transcribe: { push: () => finals.splice(0).map((text) => ({ type: "final" as const, text })) } };
  const sent: DuplexMessage[] = [];
  const session = createDuplexSession(deps, (m) => sent.push(m));
  return { session, spoken, turns, sent, say: (text: string) => { finals = [text]; session.audio(new Int16Array(320)); } };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 80));

test("the session opens by saying the offer's plain line", async () => {
  const { actor, deviceId } = await setup();
  const { session, spoken } = rig(actor, deviceId);
  for (let i = 0; i < 10; i++) { session.tick(); await tick(); }
  expect(spoken[0]).toBe("I have something for you.");
  session.close();
});

test("the person's next words answer that offer, and the line is not said twice", async () => {
  const { actor, deviceId, offer } = await setup();
  const { session, turns, say, spoken } = rig(actor, deviceId);
  for (let i = 0; i < 6; i++) { session.tick(); await tick(); }
  say("yes please");
  for (let i = 0; i < 8; i++) { session.tick(); await tick(); }
  expect(turns.length).toBeGreaterThan(0);
  expect(turns[0]?.[3]).toMatchObject({ ask_answer: { offer_id: offer.id, approved: true } });
  expect(spoken.filter((line) => line === "I have something for you.")).toHaveLength(1);
  session.close();
});

test("a session with no offer waiting says nothing first and its turns carry no offer", async () => {
  const { actor, deviceId } = await setup();
  db.update(robotOffers).set({ state: "declined" }).run();
  const { session, spoken, turns, say } = rig(actor, deviceId);
  for (let i = 0; i < 4; i++) { session.tick(); await tick(); }
  expect(spoken).toEqual([]);
  say("what time is it");
  for (let i = 0; i < 8; i++) { session.tick(); await tick(); }
  expect(turns[0]?.[3]).not.toHaveProperty("ask_answer");
  session.close();
});
