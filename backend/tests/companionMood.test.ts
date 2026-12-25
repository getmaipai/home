// HUM-MOOD-01: the companion's own mood after a talk is kept, still there an hour later in a new conversation on any surface,
// and gone after the window. It reaches the real turn context as a labelled self fact (SELF-01), never as words the person said.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setPromptClockForBench } from "@/lib/benchSampling";
import { __resetCompanionMoodForTests } from "@/lib/companionMood";
import { classifyTurnSignal } from "@/lib/turnSignal";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

let clock = Date.UTC(2026, 11, 25, 15, 0);
beforeEach(() => { resetDb(); __resetCompanionMoodForTests(); clock = Date.UTC(2026, 11, 25, 15, 0); __setPromptClockForBench(() => new Date(clock)); });
afterAll(() => { __setPromptClockForBench(null); resetDb(); });

async function actor(): Promise<PersonRow> {
  expect((await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
}
async function selfFacts(row: PersonRow, utterance: string, emotion: "sadness" | "neutral" = "neutral", surface: "chat" | "robot" = "chat"): Promise<string> {
  const base = classifyTurnSignal({ text: utterance, ageBand: "adult", commandOpeners: new Set<string>() });
  const signal = { ...base, expressed_emotion: emotion, emotion_intensity: emotion === "neutral" ? "none" : "high" } as typeof base;
  const state = withTurnDefaults({ actor: row, surface, conversationId: "", signal } as never);
  const { output } = await contextNode(state, { utterance }, new AbortController().signal);
  return output.items.find((item) => item.id === "self-facts")?.text ?? "";
}

describe("the companion's mood lasts", () => {
  test("a sad talk leaves a concerned mood that shapes a new conversation an hour later", async () => {
    const row = await actor();
    expect(await selfFacts(row, "my day was awful", "sadness")).not.toContain("- mood:");
    clock += 60 * 60_000;
    const later = await selfFacts(row, "hi again");
    expect(later).toContain("- mood:");
    expect(later).toMatch(/concerned/);
    expect(later).toContain("earlier talk");
    expect(later).not.toContain("awful");
  });

  test("a robot turn from a speaker nobody recognized neither gets nor leaves a mood", async () => {
    const row = await actor();
    await selfFacts(row, "my day was awful", "sadness", "robot");
    clock += 30 * 60_000;
    expect(await selfFacts(row, "hello", "neutral", "chat")).not.toContain("- mood:");
  });

  test("it fades: nothing after the window", async () => {
    const row = await actor();
    await selfFacts(row, "my day was awful", "sadness");
    clock += 7 * 60 * 60_000;
    expect(await selfFacts(row, "hello")).not.toContain("- mood:");
  });
});
