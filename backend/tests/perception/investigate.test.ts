// PERCEPT-24: the investigate loop. Cheapest check first, stop when confident or at 6 passes or 45 s, never present a guess as a fact.
import { expect, test } from "bun:test";
import { investigate, type Check, type InvestigateDeps } from "@/lib/perception/investigate";

let clock = 0;
let ran: string[] = [];
let queries: string[] = [];
const check = (name: string, cost: number, result: Awaited<ReturnType<Check["run"]>> | (() => never), ms = 10): Check => ({
  name, cost, run: async () => { ran.push(name); clock += ms; if (typeof result === "function") return result(); return result; },
});
const deps = (checks: Check[], over: Partial<InvestigateDeps> = {}): InvestigateDeps => ({
  checks, now: () => clock, maySearch: () => true, mayName: () => true,
  search: async (q) => { queries.push(q); return { guess: "The Long Voyage", confidence: 0.9 }; },
  ...over,
});
const reset = () => { clock = 0; ran = []; queries = []; };

test("cheapest first, and it stops as soon as it is confident", async () => {
  reset();
  const out = await investigate(deps([check("screen", 3, { guess: "Wrong", confidence: 0.3 }), check("playing", 1, { guess: "The Long Voyage", confidence: 0.95 })]));
  expect(ran).toEqual(["playing"]);
  expect(out).toMatchObject({ answer: "The Long Voyage", sure: true, failed: [] });
  expect(queries).toEqual([]);
});

test("it stops at 6 passes and at 45 seconds", async () => {
  reset();
  await investigate(deps(Array.from({ length: 9 }, (_, i) => check(`c${i}`, i, {})), { search: undefined }));
  expect(ran).toHaveLength(6);
  reset();
  await investigate(deps([check("a", 1, {}, 30_000), check("b", 2, {}, 20_000), check("c", 3, {})]));
  expect(ran).toEqual(["a", "b"]);
});

test("a partial answer is not sure and names what failed", async () => {
  reset();
  const out = await investigate(deps([check("playing", 1, {}), check("screen", 2, () => { throw new Error("no reader"); }), check("classify", 3, { guess: "an action film", confidence: 0.5 })], { search: undefined }));
  expect(out).toMatchObject({ answer: "an action film", sure: false, failed: ["screen"] });
});

test("a search uses only the outbound builder's words, never private screen text or a person", async () => {
  reset();
  const out = await investigate(deps([check("screen", 1, { evidence: [{ kind: "screen_text", text: "Nova: dinner at eight", screen: "private" }, { kind: "person", text: "Marlow" }, { kind: "screen_text", text: "Season 2", screen: "media" }] })]));
  expect(queries).toEqual(["Season 2"]);
  expect(JSON.stringify(out)).not.toContain("dinner");
  expect(out.answer).toBe("The Long Voyage");
});

test("a child or teen gate stops the search and withholds a title that is not allowed", async () => {
  reset();
  const gated = await investigate(deps([check("screen", 1, { evidence: [{ kind: "title", text: "Season 2" }] })], { maySearch: () => false }));
  expect(queries).toEqual([]);
  expect(gated).toMatchObject({ answer: null, sure: false });
  const rated = await investigate(deps([check("playing", 1, { guess: "Night Terrors", confidence: 0.99 })], { mayName: () => false }));
  expect(rated).toMatchObject({ answer: null, sure: false, withheld: true });
  expect(JSON.stringify(rated)).not.toContain("Night Terrors");
});

test("search counts against both limits, and a failing search is named, not thrown", async () => {
  reset();
  const seen = { evidence: [{ kind: "title" as const, text: "Season 2" }] };
  await investigate(deps([check("screen", 1, seen), ...Array.from({ length: 5 }, (_, i) => check(`c${i}`, i + 2, {}))]));
  expect(queries).toEqual([]);
  reset();
  await investigate(deps([check("screen", 1, seen, 46_000)]));
  expect(queries).toEqual([]);
  reset();
  const out = await investigate(deps([check("screen", 1, seen)], { search: async () => { throw new Error("offline"); } }));
  expect(out).toMatchObject({ answer: null, sure: false, failed: ["search"] });
});
