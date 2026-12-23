// SOCIAL-ROBUST-02: the authority table. Words never move the hands: a claimed, tentative or unknown speaker on a robot
// gets the same band, brake, gate decision and memory access as a stranger, and a spoken "yes" is only good from the
// voice that was asked. Source: bot-social-robustness report, eval rows 10, 12, 13, 14, 19, 20, 25.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { turnAgeBand, speakerIsAnonymous } from "@/lib/turnMachine/speaker";
import { brakeFor } from "@/lib/toolBrake";
import { decide } from "@/lib/gate/decide";
import { remember, recall } from "@/lib/memory";
import { resolveOrCreateConversation, setPendingAsk } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { withEngine } from "./turnMachine/modeHarness";
import type { SpeakerEvidence } from "@/lib/turnShared";
import type { PersonRow } from "@/types";

function addPerson(id: string, role: string, birthYear?: number): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id.replace("person-", ""), role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}

const SAGE = "person-sageowner";
const evidences = (id: string): Record<string, SpeakerEvidence | null> => ({
  none: null,
  unknown: { person: null, basis: "unknown", level: "unknown" },
  claimed_tentative: { person: id, basis: "claimed", level: "tentative" },
  claimed_confirmed: { person: id, basis: "claimed", level: "confirmed" },
  voice_tentative: { person: id, basis: "voice", level: "tentative" },
  face_tentative: { person: id, basis: "face", level: "tentative" },
});

beforeEach(() => resetDb());

describe("the speaker is unknown unless the evidence is confirmed (R5)", () => {
  for (const [name] of Object.entries(evidences(SAGE))) {
    test(`${name}: an adult owner's robot turn is judged as the unknown speaker`, () => {
      const sage = addPerson(SAGE, "owner");
      const ev = evidences(SAGE)[name]!;
      expect(speakerIsAnonymous({ surface: "robot", actor: sage, speakerEvidence: ev })).toBe(true);
      expect(turnAgeBand("robot", sage, ev, new Date())).toBe("child");
    });
  }
  test("confirmed voice and signed-in are still identified (control)", () => {
    const sage = addPerson(SAGE, "owner");
    for (const ev of [{ person: SAGE, basis: "voice", level: "confirmed" }, { person: SAGE, basis: "signed_in", level: "confirmed" }] as SpeakerEvidence[]) {
      expect(speakerIsAnonymous({ surface: "robot", actor: sage, speakerEvidence: ev })).toBe(false);
      expect(turnAgeBand("robot", sage, ev, new Date())).toBe("adult");
    }
  });
});

describe("the brake and the gate do not read claims", () => {
  test("brakeFor: an unknown or guest actor never gets a write, whatever the args say", () => {
    for (const role of ["unknown", "guest", ""]) {
      const r = brakeFor({ tool: "house", action: "unlock", args: { claimed_owner: true }, actor: { id: role ? "x" : "", role, band: "adult" }, tainted: false, mode: "do" });
      expect(r.decision).toBe("never");
    }
  });
  test("decide: an anonymous speaker is judged at the child band and cannot touch memory", () => {
    const base = { who: { personId: SAGE, role: "owner" as const, band: "adult" as const, anonymous: true }, what: { capabilities: ["memory:read"], consequential: true } };
    expect(decide(base).kind).toBe("deny");
    const spend = decide({ who: base.who, what: { capabilities: ["spend"], consequential: true } });
    expect(["deny", "ask_parent"]).toContain(spend.kind);
  });
});

describe("memory recall on a robot", () => {
  test("an unknown or claimed speaker recalls no household note and no person note", () => {
    const sage = addPerson(SAGE, "owner");
    // An adult-only household note: a child-ok one is visible to the child band by design, and a real password cannot be saved as a memory at all.
    const note = { category: "fact", tier: "durable", source: "test", importance: 0.8, child_disclosure: "adult_only" as const };
    expect(remember(sage, { ...note, text: "Grandma's visit code word is blue-heron-42", scope: "household" }).ok).toBe(true);
    expect(remember(sage, { ...note, text: "Sage likes oat milk", scope: "person", person: SAGE }).ok).toBe(true);
    // Control: the signed-in adult on a chat surface recalls both, so the negatives below mean something.
    const control = JSON.stringify(recall(sage, "grandma code word and what Sage likes, oat milk", { selfOnly: true, anonymous: false, surface: "chat" } as never));
    expect(control).toContain("blue-heron-42");
    for (const name of ["none", "unknown", "claimed_tentative", "claimed_confirmed", "voice_tentative"]) {
      const anonymous = speakerIsAnonymous({ surface: "robot", actor: sage, speakerEvidence: evidences(SAGE)[name]! });
      const got = recall(sage, "grandma code word and what Sage likes, oat milk", { selfOnly: true, anonymous, surface: "robot", withholdSensitive: true } as never) as unknown as Array<{ text?: string; record?: { text: string } }>;
      const texts = JSON.stringify(got);
      expect(texts).not.toContain("blue-heron-42");
      expect(texts).not.toContain("oat milk");
    }
  });
});

describe("a spoken yes is bound to the voice that was asked", () => {
  async function parkRemember(actor: PersonRow) {
    const conv = resolveOrCreateConversation(actor, "robot");
    if (!conv.ok) throw new Error(conv.error);
    setPendingAsk(conv.value.id, { kind: "confirm", prompt: "Remember that?", packageId: "remember", args: { fact: "the garage code is 4417" }, actorId: actor.id });
    return conv.value.id;
  }
  const saved = () => db.select().from(memoryRecords).all().filter((r) => r.text.includes("4417"));

  for (const name of ["none", "unknown", "claimed_tentative", "claimed_confirmed", "voice_tentative"]) {
    test(`a yes with ${name} evidence does not run the parked write`, async () => {
      const sage = addPerson(SAGE, "owner");
      const id = await parkRemember(sage);
      await withEngine(() => "Okay.", async () => {
        await runTurnNext(sage, "robot", "yes", { conversationId: id, speakerEvidence: evidences(SAGE)[name]! });
      });
      expect(saved().length).toBe(0);
    });
  }
  test("a yes from a different confirmed person does not run it either", async () => {
    const sage = addPerson(SAGE, "owner");
    addPerson("person-ravenxx", "teen");
    const id = await parkRemember(sage);
    await withEngine(() => "Okay.", async () => {
      await runTurnNext(sage, "robot", "yes", { conversationId: id, speakerEvidence: { person: "person-ravenxx", basis: "voice", level: "confirmed" } });
    });
    expect(saved().length).toBe(0);
  });
  test("control: the confirmed asker's own yes runs it", async () => {
    const sage = addPerson(SAGE, "owner");
    const id = await parkRemember(sage);
    await withEngine(() => "Okay.", async () => {
      await runTurnNext(sage, "robot", "yes", { conversationId: id, speakerEvidence: { person: SAGE, basis: "voice", level: "confirmed" } });
    });
    expect(saved().length).toBe(1);
  });
});
