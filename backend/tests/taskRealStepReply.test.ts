// TASK-03/04/05 (wired): the real runPlanStep carries the three things a task step may ask for besides a house action: a web search,
// one question for the owner, and one read-only page read. Without this the hosted-browser read, the question and the resume were
// only reachable through test doubles. The owner's answer reaches the model on the resumed step.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { realDeps, __setPlanStepModelForTests } from "@/lib/errands/errand";
import type { PersonRow } from "@/types";

let owner: PersonRow;
beforeEach(() => {
  resetDb();
  owner = db.select().from(people).where(eq(people.id, createBenchPeople().owner.id)).get() as PersonRow;
});
afterEach(() => __setPlanStepModelForTests(null));

const reply = (body: unknown) => __setPlanStepModelForTests(async () => ({ ok: true, text: typeof body === "string" ? body : JSON.stringify(body) } as never));
const step = (answer: string | null = null) => realDeps.runPlanStep!("Weekend away", "Find three options", [], owner, answer, null);

describe("the real plan step reply carries search, question and read", () => {
  test("a search request is returned as a short query", async () => {
    reply({ result: "Searching.", search: "weekend getaways under 400 dollars" });
    expect((await step()).search).toBe("weekend getaways under 400 dollars");
  });
  test("one question is returned for the owner", async () => {
    reply({ result: "Need a number.", question: "What is the budget?" });
    expect((await step()).question).toBe("What is the budget?");
  });
  test("a page read is returned only as look or read with an address", async () => {
    reply({ result: "Reading.", read: { verb: "read", url: "https://example.com/a" } });
    expect((await step()).read).toEqual({ verb: "read", url: "https://example.com/a" });
    reply({ result: "Reading.", read: { verb: "click", url: "https://example.com/a" } });
    expect((await step()).read).toEqual({ verb: "click", url: "https://example.com/a" });
    reply({ result: "Reading.", read: "nonsense" });
    expect((await step()).read).toBeUndefined();
    reply({ result: "Reading.", search: 5, question: "" });
    const none = await step();
    expect(none.search).toBeUndefined();
    expect(none.question).toBeUndefined();
  });
  test("the owner's answer is in what the model is sent on the resumed step", async () => {
    let sent = "";
    __setPlanStepModelForTests((async (messages: { content: string }[]) => { sent = JSON.stringify(messages); return { ok: true, text: "{\"result\":\"ok\"}" }; }) as never);
    await step("About 400 dollars");
    expect(sent).toContain("About 400 dollars");
  });
});
