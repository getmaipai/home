import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { seedCodeDemoSessions } from "../../scripts/seedCodeDemo";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createArtifact } from "@/lib/artifacts";
import { createConversation, insertProvisionalTurn, setPendingAsk } from "@/lib/conversationHistory";
import { listJobsForViewer } from "@/lib/jobs";
import { workStatus } from "@/lib/workStatus";
import { startRig } from "./codingRig";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });

function chat(): string {
  const made = createConversation(people.owner);
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
const park = (id: string, over: Record<string, unknown> = {}) =>
  setPendingAsk(id, { kind: "confirm", packageId: "lists", args: {}, prompt: "Add milk to the list?", turnId: "turn-marlow1", actorId: people.owner.id, ...over });
const read = (id: string) => workStatus(people.owner, { kind: "chat", id });

describe("the chat's work status", () => {
  test("a chat with no plan is quiet with empty lists", () => {
    const status = read(chat())!;
    expect(status.state).toBe("quiet");
    expect(status.progress).toBeNull();
    expect([status.needs_you, status.tasks, status.helpers, status.results]).toEqual([[], [], [], []]);
  });

  test("a parked ask appears in needs_you, and Activity agrees", () => {
    const id = chat();
    park(id);
    const status = read(id)!;
    expect(status.state).toBe("needs_you");
    expect(status.needs_you).toEqual([{ id: `ask:${id}`, line: "Add milk to the list?", ref: { kind: "chat", id }, action: "show" }]);
    expect(listJobsForViewer(people.owner).some((row) => row.id === `ask:${id}`)).toBe(true);
    setPendingAsk(id, null);
    expect(read(id)!.needs_you).toEqual([]);
  });

  test("an expired ask, or one that is not a card, waits on nobody", () => {
    const id = chat();
    park(id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(read(id)!.needs_you).toEqual([]);
    park(id, { kind: "lookup" });
    expect(read(id)!.needs_you).toEqual([]);
  });

  test("a reply being written is working; a document the chat made is a result", () => {
    const id = chat();
    insertProvisionalTurn(people.owner, "chat", id, "turn-marlow1", "Plan the garden");
    expect(read(id)!.state).toBe("working");
    createArtifact({ conversationId: id, turnId: "turn-marlow1", kind: "markdown", title: "Garden plan", body: "# Beds", createdBy: people.owner.id, provenance: "test" });
    const status = read(id)!;
    expect(status.results.map((row) => [row.label, row.state])).toEqual([["Garden plan", "ready"]]);
    expect(status.goal).toEqual({ text: "Plan the garden", source: "first_message" });
  });

  test("only the viewer's own chat: not an admin reading a child's, not an unknown kind", () => {
    const id = chat();
    const others = Object.values(people).filter((person) => person.id !== people.owner.id);
    expect(others.length).toBeGreaterThan(0);
    for (const person of others) expect(workStatus(person, { kind: "chat", id })).toBeNull();
    expect(workStatus(people.owner, { kind: "nothing", id })).toBeNull();
    expect(workStatus(people.owner, { kind: "__proto__", id })).toBeNull();
  });
});

describe("a chat that coding sessions were started from", () => {
  const seed = process.env.MAIPAI_DEV_SEED;
  let rig: ReturnType<typeof startRig> | undefined;
  afterEach(() => { rig?.restore(); if (seed === undefined) delete process.env.MAIPAI_DEV_SEED; else process.env.MAIPAI_DEV_SEED = seed; });

  test("lists them as helpers, with the approval one of them waits on", () => {
    rig = startRig(); people = createBenchPeople(); // Coding on, as on the demo hub (the rig resets the data).
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, people.owner.id);
    const status = read("conv-demopara")!;
    expect(status.helpers.map((h) => h.title)).toEqual(["Resize the gallery images", "Build the gallery grid", "Dark theme for the gallery"]);
    expect(status.needs_you).toEqual([{ id: "creq-demopara2", line: "Allow a command?", ref: { kind: "coding", id: "csess-demopara2" }, action: "open" }]);
    expect(status.state).toBe("needs_you");
    expect(status.line).toBe("Allow a command?");
    for (const person of Object.values(people).filter((p) => p.id !== people.owner.id)) expect(workStatus(person, { kind: "chat", id: "conv-demopara" })).toBeNull();
  });
});
