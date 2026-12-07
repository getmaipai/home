// RESEARCH-COVER-01: both live runs held the fact in the notes but the final answer dropped one part of the question.
// The analysis keeps which part each claim answers, the reply brief lists the claims under their parts, and the coverage
// check beside the claim check writes back any part the writer left out that the analysis held claims for.
import { describe, expect, test } from "bun:test";
import { analysisPrompt, parseAnalysis, replyBrief, type AnalysisClaim } from "@/lib/turnMachine/researchPipeline";
import { checkCoverage, type CoveragePart } from "@/lib/turnMachine/nodes/answer";

const claim = (text: string, n: number, part?: string): AnalysisClaim => ({ claim: text, status: "established", sources: [n], ...(part !== undefined ? { part } : {}) });
const PARTS = ["why it ended", "what came after"];

describe("the analysis keeps the part a claim answers", () => {
  test("the prompt asks every claim for the part it answers, copied as written", () => {
    expect(analysisPrompt(null, "q", "LEDGER", "", PARTS)).toContain('"part": "the part this claim answers, copied as written from the list below"');
    expect(analysisPrompt(null, "q", "LEDGER", "")).not.toContain("the part this claim answers");
  });

  test("parseAnalysis keeps a part that matches one of the parts asked for and drops one that matches none", () => {
    const reply = JSON.stringify({
      claims: [
        { claim: "Ratings fell.", status: "established", sources: [1], part: "why it ended" },
        { claim: "A revival followed.", status: "established", sources: [2], part: "an unrelated phrase with other words" },
        { claim: "No part given.", status: "established", sources: [1], part: "" },
      ],
      conflicts: [], gaps: [], guesses: [], parts: [],
    });
    const analysis = parseAnalysis(reply, new Set([1, 2]), PARTS)!;
    expect(analysis.claims[0]!.part).toBe("why it ended");
    expect(analysis.claims[1]!.part).toBeUndefined();
    expect(analysis.claims[2]!.part).toBeUndefined();
  });
});

describe("the reply brief lists the claims under their parts", () => {
  const analysis = { claims: [claim("Ratings fell.", 1, "why it ended"), claim("A revival followed.", 2, "what came after")], conflicts: [], gaps: [], guesses: [], uncovered: [] };

  test("each part is a numbered line with its claims (status word kept) under it", () => {
    const text = replyBrief(null, analysis, "", null, { parts: PARTS });
    expect(text).toContain("1. why it ended\n- established: Ratings fell. [1]");
    expect(text).toContain("2. what came after\n- established: A revival followed. [2]");
  });

  test("a claim with no part still goes under its status, and without parts the old grouping stands", () => {
    const loose = { ...analysis, claims: [...analysis.claims, { claim: "A loose note.", status: "reported" as const, sources: [2] }] };
    expect(replyBrief(null, loose, "", null, { parts: PARTS })).toContain("reported:\n- A loose note. [2]");
    expect(replyBrief(null, analysis, "", null)).toContain("established:\n- Ratings fell. [1]");
  });
});

describe("the coverage check beside the claim check", () => {
  /** Scripted writer: the answer covers part 1 and omits part 2 while the analysis holds a claim for it. */
  const parts: CoveragePart[] = [
    { part: "why it ended", claims: [claim("Ratings fell after weak timeslot results.", 1, "why it ended")] },
    { part: "what came after", claims: [claim("A revival followed two years later.", 2, "what came after")] },
  ];
  const answer = "It ended because its ratings fell [1].";
  const evidence = ["Its ratings fell after weak timeslot results.", "A revival followed two years later."];

  /** One judge for all three prompts: it answers the coverage verdict, the claim check, or writes the repair paragraph. */
  const scripted = (verdict: unknown, paragraph: string, seen: string[]) => async (prompt: string): Promise<string | null> => {
    seen.push(prompt);
    if (prompt.includes('"covered"')) return typeof verdict === "string" ? verdict : JSON.stringify({ covered: verdict });
    if (prompt.includes('"supported"')) return '{"supported": true}';
    return paragraph;
  };

  test("a part the answer omitted but the analysis holds claims for gains a paragraph with a valid [n]", async () => {
    const seen: string[] = [];
    const out = await checkCoverage(answer, parts, scripted([true, false], "Two years later a revival followed [2].", seen), { evidence });
    expect(out.startsWith(answer)).toBe(true);
    expect(out).toContain("[2]");
    expect(out).not.toContain("not confirmed");
    // The repair prompt carries the part's own claims with their citations.
    const repair = seen.find((p) => p.includes("An answer left out one part"));
    expect(repair).toContain("A revival followed two years later. [2]");
  });

  test("a covered part adds nothing, and a judge that throws leaves the text unchanged", async () => {
    expect(await checkCoverage(answer, parts, scripted([true, true], "unused", []), { evidence })).toBe(answer);
    const boom = async (): Promise<string> => { throw new Error("judge down"); };
    expect(await checkCoverage(answer, parts, boom, { evidence })).toBe(answer);
  });

  test("a part with no claims is left alone: no paragraph, no not-found line", async () => {
    const seen: string[] = [];
    const withEmpty: CoveragePart[] = [...parts, { part: "who said what", claims: [] }];
    const out = await checkCoverage(answer, withEmpty, scripted([true, false, false], "A revival followed [2].", seen), { evidence });
    expect(out.split("\n\n")).toHaveLength(2); // only the one repair paragraph was appended; the claimless part added nothing
    expect(seen.filter((p) => p.includes("An answer left out one part"))).toHaveLength(1);
    expect(out).not.toMatch(/not found/i);
  });

  test("when no part has claims the judge is not called at all", async () => {
    let calls = 0;
    const counting = async (): Promise<string | null> => { calls += 1; return '{"covered": [false]}'; };
    expect(await checkCoverage(answer, [{ part: "what came after", claims: [] }], counting)).toBe(answer);
    expect(calls).toBe(0);
  });

  test("a judge that never answers is cut by the time cap and leaves the text as written", async () => {
    const slow = (): Promise<string> => new Promise<string>(() => {});
    expect(await checkCoverage(answer, parts, slow, { evidence, deadlineMs: 50 })).toBe(answer);
  });
});
