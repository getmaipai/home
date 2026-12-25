// A companion switch resolves only when the named target is a known companion; every other phrase is an ordinary message.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { PERSONAS } from "@/lib/persona";
import { switchCompanionByName } from "@/lib/companionDefault";
import { commandsNode } from "@/lib/turnMachine/nodes/commands";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { commandOpeners, loadAllManifests } from "@/lib/turnShared";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function owner(): Promise<PersonRow> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
}

test("ordinary requests shaped like a switch are not taken as one", async () => {
  const person = await owner();
  for (const name of ["music", "my wife", "coffee", "Zorp"]) expect(switchCompanionByName(person, name)).toEqual({ handled: false });
});

test("a real companion name still switches", async () => {
  const person = await owner();
  const known = PERSONAS.find((p) => p.id === "rivet")!;
  const out = switchCompanionByName(person, known.display_name.toUpperCase());
  expect(out).toMatchObject({ handled: true, text: `Okay, you're talking with ${known.display_name} now.` });
});

test("through the turn command node: the three phrases pass through, a roster name switches", async () => {
  const person = await owner();
  const run = async (utterance: string) => {
    const signal = classifyTurnSignal({ text: utterance, ageBand: "adult", commandOpeners: commandOpeners(loadAllManifests()) });
    const state = { actor: person, surface: "chat", speakerEvidence: null, signal, temporary: false, turnId: "t-1", conversationId: "c-1", outcomes: [] } as never;
    return (await commandsNode(state, { utterance }, new AbortController().signal)).output as { matched?: boolean; text?: string };
  };
  for (const phrase of ["put music on", "talk to my wife", "get me coffee"]) {
    const out = await run(phrase);
    expect(out.text ?? "").not.toContain("companion called");
    expect(out.text ?? "").not.toContain("talking with");
  }
  const known = PERSONAS.find((p) => p.id === "rivet")!;
  const out = await run(`talk to ${known.display_name}`);
  expect(out).toMatchObject({ matched: true, text: `Okay, you're talking with ${known.display_name} now.` });
});
