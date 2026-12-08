// memory-r4 B1: compound questions recall on each clause.
import { describe, expect, test } from "bun:test";
import { mergeRecallMatches, splitQueryClauses } from "@/lib/memoryQuery";

describe("splitQueryClauses", () => {
  test("a compound question splits into its clauses", () => {
    expect(splitQueryClauses("What's my daughter's name and what's happening with her next fall?")).toEqual(["What's my daughter's name", "what's happening with her next fall"]);
    expect(splitQueryClauses("Tell me about the dentist. Then my blood pressure pills")).toEqual(["Tell me about the dentist", "Then my blood pressure pills"]);
  });
  test("a single question or short fragments are not compound", () => {
    expect(splitQueryClauses("What's my dog's name?")).toEqual([]);
    expect(splitQueryClauses("salt and pepper")).toEqual([]);
  });
});

describe("mergeRecallMatches", () => {
  const match = (id: string, score: number) => ({ record: { id }, score }) as never;
  test("each record once at its best score, best first", () => {
    const merged = mergeRecallMatches([[match("a", 0.5), match("b", 0.4)], [match("b", 0.7), match("c", 0.3)]]);
    expect(merged.map((m) => [m.record.id, m.score])).toEqual([["b", 0.7], ["a", 0.5], ["c", 0.3]]);
  });
});
