// The plan step asks the engine for structured output (a JSON schema through the existing model-call path) with one typed action, so
// the model decides to search, ask or read in a shape the engine enforces; no wordlist reads prose for intent. A prose-only reply is
// still a plain result, exactly as before.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { realDeps, __setPlanStepModelForTests } from "@/lib/errands/errand";
import type { PersonRow } from "@/types";

let owner: PersonRow;
beforeEach(() => { resetDb(); owner = db.select().from(people).where(eq(people.id, createBenchPeople().owner.id)).get() as PersonRow; });
afterEach(() => __setPlanStepModelForTests(null));

type Seen = { options: { response_format?: { type?: string; json_schema?: { name?: string; schema?: Record<string, any> } } } };
const seen: Seen[] = [];
const model = (text: string) => __setPlanStepModelForTests((async (_m: unknown, options: Seen["options"]) => { seen.push({ options }); return { ok: true, text }; }) as never);
const run = (found: { title: string; url: string; text: string }[] = []) => realDeps.runPlanStep!("Compare two robot vacuums", "Find reviews of both", found, owner, null, null);

describe("plan step structured output", () => {
  test("the call carries a json schema with the typed actions", async () => {
    seen.length = 0; model(JSON.stringify({ result: "ok", search: null, question: null, read: null }));
    await run([{ title: "A", url: "https://a.example.com/x", text: "t" }]);
    const format = seen[0]!.options.response_format!;
    expect(format.type).toBe("json_schema");
    const props = format.json_schema!.schema!.properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["result", "search", "question", "read"]));
    expect(JSON.stringify(props.search)).toContain("query");
    expect(JSON.stringify(props.question)).toContain("text");
    expect(JSON.stringify(props.read)).toContain("address");
  });

  test("read may only name an address from the search results in the prompt", async () => {
    seen.length = 0; model(JSON.stringify({ result: "ok", search: null, question: null, read: null }));
    await run([{ title: "A", url: "https://a.example.com/x", text: "t" }, { title: "B", url: "https://b.example.com/y", text: "t" }]);
    const read = JSON.stringify(seen[0]!.options.response_format!.json_schema!.schema!.properties.read);
    expect(read).toContain("https://a.example.com/x");
    expect(read).toContain("https://b.example.com/y");
    seen.length = 0; model(JSON.stringify({ result: "ok", search: null, question: null, read: null }));
    await run([]);
    expect(JSON.stringify(seen[0]!.options.response_format!.json_schema!.schema!.properties.read)).not.toContain("address");
  });

  test("a prose-only reply is a plain result and nothing is guessed from it", async () => {
    model("A web search is needed to compare these vacuums.");
    const out = await run();
    expect(out).toEqual({ result: "A web search is needed to compare these vacuums." });
  });

  test("typed search, question and read replies run", async () => {
    const found = [{ title: "A", url: "https://a.example.com/x", text: "t" }];
    model(JSON.stringify({ result: "", search: { query: "best robot vacuum 2026 reviews" }, question: null, read: null }));
    expect((await run()).search).toBe("best robot vacuum 2026 reviews");
    model(JSON.stringify({ result: "", search: null, question: { text: "What is your budget?", options: ["100", "300"] }, read: null }));
    expect((await run()).question).toBe("What is your budget?");
    model(JSON.stringify({ result: "", search: null, question: null, read: { address: "https://a.example.com/x" } }));
    expect((await run(found)).read).toEqual({ verb: "read", url: "https://a.example.com/x" });
  });
});
