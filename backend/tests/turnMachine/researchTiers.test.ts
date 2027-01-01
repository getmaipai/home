// RESEARCH-TIER-01: research depth follows the answer style. Instant keeps the record's one tool round, Thinking takes up to
// four, Max up to twelve; later rounds see what the earlier ones searched and read, source numbers run across the searches,
// and a teen or child never gets more than one round. The real machine, a scripted model over HTTP, and a fake SearXNG over
// HTTP that answers each query with pages from different sites.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { useDefaultScriptedStack } from "../stackFixture";
import { addBenchTeen, createBenchPeople, startRecordingProxy, type BenchPeople } from "../../scripts/bench/conversationRunner";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext, runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { __setChatWindowContextForTests } from "@/lib/roleHealth";
import { PageDeclinedError, __setPageReaderForTests, __resetSearchCacheForTests } from "@/lib/packageHost";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { __setEvidenceFloorOffForTests, __setResearchCapForTests, rewordEmptyQuery, researchCutAt, researchNoNewRound, budgetForStyle, dropUnknownCitations, dropUnsupportedCredits, isRepeatQuery, roundAddedNothing } from "@/lib/turnMachine/research";
import { __setWebSearchToolDeadlineForTests } from "@/lib/webSearchBudget";
import { resolveTurnBudget } from "@/lib/turnMachine/budget";
import { RESEARCH_HOST_PAGES_MAX, RESEARCH_PAGES_MAX, newResearchBudget, noteDeclined, notePageRead, researchPageAllowed } from "@/lib/researchBudget";
import { researchStepsFor } from "@/lib/conversationHistory";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { __setQueryWriterForTests } from "@/lib/turnMachine/nodes/model";
import { __setNoteWriterForTests } from "@/lib/turnMachine/pageNotes";
import { __setStageWritersForTests } from "@/lib/turnMachine/researchPipeline";
import { __setEntityPinForTests } from "@/lib/turnMachine/entityPin";
import { __setBackboneWriterForTests } from "@/lib/turnMachine/backbone";

let people: BenchPeople;
let searx: ReturnType<typeof Bun.serve>;
let searxQueries: string[] = [];
let sameResults = false;
let searxDelayMs = 0;
let extraRows: { title: string; url: string; content: string }[] = [];
let emptyWhen: RegExp | null = null;
let refillPace = false;

const UTTERANCE = "the 1980s TV series V only had one season, tell me why the series was cancelled and what happened after";
const QUERIES = [
  "V 1980s series season",
  "V series cancelled why",
  "V series creator interview plans",
  "V series novel sequel",
  "V series reboot",
  "V series final episode threads",
  "V series cast interview ending",
  "V series ratings network",
  "V series comic continuation",
  "V series season two plans",
  "V series writers room notes",
  "V series convention panel",
  "V series extra thirteenth",
];

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  __resetSearchCacheForTests();
  __setChatWindowContextForTests(32768);
  people = createBenchPeople();
  addBenchTeen(people);
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  __setToolOfferOverridesForTests(["websearch"]);
  searxQueries = [];
  sameResults = false;
  searxDelayMs = 0;
  extraRows = [];
  emptyWhen = null;
  refillPace = false;
  __setClaimJudgeForTests(async () => '{"supported": true}');
  __setQueryWriterForTests(async () => null);
  __setEvidenceFloorOffForTests(true); // the scripted harness writes no notes, so every turn is thin; the floor's own tests switch it on
  __setNoteWriterForTests(async () => null);
  __setStageWritersForTests({ brief: async () => null, analysis: async () => null });
  searx = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname === "/config") return Response.json({ engines: [] });
      const q = url.searchParams.get("q") ?? "";
      searxQueries.push(q);
      if (searxDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, searxDelayMs));
      if (refillPace) __resetRateLimiterForTests(); // Home paces searches at a burst of three; this test is about the retries, not the pace
      if (emptyWhen?.test(q)) return Response.json({ results: [] });
      const n = sameResults ? 1 : searxQueries.length;
      return Response.json({ results: [...extraRows, ...[1, 2, 3].map((i) => ({ title: `Page ${n}.${i} about ${q}`, url: `https://site${n}x${i}.example/page`, content: `Snippet ${n}.${i} for ${q}` }))] });
    },
  });
  setHouseholdSettingValue("search.searxng_url", `http://127.0.0.1:${searx.port}`);
  setHouseholdSettingValue("search.web_sources", ["searxng"]);
  __setPageReaderForTests(async (url) => ({ type: "document", file_id: "f", url, title: "A page", text: `Text of ${url} about the series.`, chunks: [], links: [], sections: [] }));
});

afterEach(() => {
  __setClaimJudgeForTests(undefined);
  __setQueryWriterForTests(undefined);
  __setNoteWriterForTests(undefined);
  __setStageWritersForTests(undefined);
  __setEntityPinForTests(undefined);
  __setBackboneWriterForTests(undefined);
  searx.stop(true);
  __setPageReaderForTests(null);
  __setChatWindowContextForTests(undefined);
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** Runs one turn against a model that wants to search `wantedRounds` times (a different query each round), then answers. */
async function turn(who: "owner" | "teen" | "child", wantedRounds: number, opts: { thinking?: boolean; max?: boolean; scope?: "reference" | "web"; queries?: string[]; perRound?: number; utterance?: string; reply?: string; badSecondCall?: boolean } = {}) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  let badCallMade = false;
  let made = 0; // searches the scripted model has asked for so far (a skipped or empty search leaves no tool message to count)
  const stub = startStubLlmServer(0, {
    scriptedChatReply: (request: ChatCompletionRequest) => {
      requests.push(request);
      return opts.reply ?? "It ended after one season [1] and the creator said more was planned [3].";
    },
    scriptedToolCalls: (request: ChatCompletionRequest) => {
      if (!request.tools || request.tools.length === 0 || request.tool_choice === "none") return undefined;
      requests.push(request);
      __resetRateLimiterForTests(); // Home's own search pace (a burst of three) would make this scripted run wait seconds per round
      const done = made;
      // A later round whose only call policy refuses (a tool that does not exist), with no text beside it.
      if (opts.badSecondCall && done === 1 && !badCallMade) { badCallMade = true; return [{ id: "call-bad", type: "function" as const, function: { name: "no_such_tool", arguments: "{}" } }]; }
      if (done >= wantedRounds) return undefined;
      const count = Math.min(opts.perRound ?? 1, wantedRounds - done);
      const calls = Array.from({ length: count }, (_, i) => ({ id: `call-${done + i + 1}`, type: "function" as const, function: { name: "websearch", arguments: JSON.stringify({ expression: (opts.queries ?? QUERIES)[done + i], scope: opts.scope ?? "web" }) } }));
      made += count;
      return calls;
    },
  });
  const proxy = startRecordingProxy(stub.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try {
    const result = await runTurnNext(people[who]!, "chat", opts.utterance ?? UTTERANCE, opts);
    if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate result");
    return { result, requests };
  } finally {
    proxy.stop();
    await stub.stop();
  }
}

const toolMessages = (request: ChatCompletionRequest) => request.messages.filter((m) => m.role === "tool");
const lastRequest = (requests: ChatCompletionRequest[]) => requests.at(-1)!;

describe("research rounds follow the answer style", () => {
  test("Instant keeps one search round however much the model wants", async () => {
    const { result } = await turn("owner", 6);
    expect(searxQueries.length).toBe(1);
    expect(result.value.reply.text.length).toBeGreaterThan(0);
  });

  // THINK-TOOLS-01: found on the live hub. In Thinking, "turn off the hallway light" was researched on the web.
  test("Thinking: when the model picks a tool that is not a search, that call runs and nothing is searched", async () => {
    const { __setToolPickerForTests } = await import("@/lib/turnMachine/research");
    __setToolPickerForTests(async () => [{ tool: "timer", args: { action: "start", seconds: 60 } }]);
    const { requests } = await turn("owner", 9, { thinking: true });
    expect(searxQueries.length).toBe(0);
    expect(requests.some((r) => r.messages.some((m) => String(m.content ?? "").includes("Searched so far")))).toBe(false);
  });

  test("Thinking takes up to four rounds, and each later round is told what was searched and which sites were read", async () => {
    const { requests } = await turn("owner", 9, { thinking: true });
    expect(searxQueries.length).toBe(4);
    const second = requests.find((r) => toolMessages(r).length === 1 && r.tool_choice !== "none")!;
    const nudge = second.messages.at(-1)!.content!.toString();
    expect(nudge).toContain("Searched so far");
    expect(nudge).toContain("V 1980s series season");
    expect(nudge).toContain("Sites read so far");
    expect(nudge).toContain("3 more searches");
  });

  test("RESEARCH-RETRY-01: a later round whose only call is refused still ends in an answer written from the pages already read, never the refusal line", async () => {
    const { result } = await turn("owner", 3, { thinking: true, badSecondCall: true });
    expect(searxQueries.length).toBe(1);
    expect(result.value.reply.text).toContain("It ended after one season");
    expect(result.value.reply.text).not.toContain("so I won't guess");
  });

  test("RESEARCH-PLAN-CARD-01: a grown-up's Thinking turn announces its planned sub-questions on the status channel before the searches, a teen's does not", async () => {
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const plan = JSON.stringify({ sub_questions: ["why the series ended", "what its makers planned next"], queries: ["V series cancelled why", "V series planned second season"] });
    for (const who of ["owner", "teen"] as const) {
      __setQueryWriterForTests(async () => plan);
      __setStageWritersForTests({ brief: async () => JSON.stringify({ subject: "the series", answer_type: "an explanation", must_contain: [], ambiguous: false, options: [], question: "", assumption: "" }), analysis: async () => null });
      const stub = startStubLlmServer(0, { scriptedChatReply: () => "It ended after one season [1].", scriptedToolCalls: () => undefined });
      const proxy = startRecordingProxy(stub.url);
      process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
      __resetLlmSupervisorForTests();
      try {
        const started = await runTurnNextStream(people[who]!, "chat", UTTERANCE, { thinking: true });
        if (!started.ok || started.kind !== "stream") throw new Error("expected a stream");
        for await (const _ of started.tokens) { /* run the turn to its end */ }
        const events = started.status.drain();
        const planned = events.find((e) => e.type === "research_plan");
        if (who === "owner") expect(planned && planned.type === "research_plan" ? planned.steps : []).toEqual(expect.arrayContaining(["why the series ended", "what its makers planned next"]));
        else expect(planned).toBeUndefined();
      } finally {
        proxy.stop();
        await stub.stop();
      }
    }
  });

  test("an Instant answer is never claim-checked", async () => {
    let calls = 0;
    __setClaimJudgeForTests(async () => { calls += 1; return '{"supported": false}'; });
    const { result } = await turn("owner", 1);
    expect(calls).toBe(0);
    expect(result.value.reply.text).not.toContain("not confirmed");
  });

  test("Max asked for without holding the lease runs as Thinking at most", async () => {
    const { requests } = await turn("owner", 9, { thinking: true, max: true });
    expect(searxQueries.length).toBe(4);
    expect(requests.length).toBeGreaterThan(0);
  });

  test("a teen or a child never gets more than one round, whatever the page sends", async () => {
    await turn("teen", 6, { thinking: true, max: true });
    expect(searxQueries.length).toBeLessThanOrEqual(1);
    searxQueries = [];
    await turn("child", 6, { thinking: true, max: true });
    expect(searxQueries.length).toBeLessThanOrEqual(1);
  });
});

describe("the stop rule, the citation check, the page budget and the stored steps", () => {
  test("a round that finds nothing new ends the searching and the turn answers", async () => {
    sameResults = true;
    const { result } = await turn("owner", 9, { thinking: true });
    expect(searxQueries.length).toBe(2);
    expect(result.value.reply.text.length).toBeGreaterThan(0);
  });

  test("citation numbers that name no source of the reply are dropped, real ones stay", () => {
    expect(dropUnknownCitations("One [1] two [3] three [9].", 3)).toEqual({ text: "One [1] two [3] three.", dropped: 1 });
    expect(dropUnknownCitations("Nothing cited.", 0)).toEqual({ text: "Nothing cited.", dropped: 0 });
  });

  test("roundAddedNothing reads source addresses, not wording", () => {
    const outcome = (urls: string[]) => ({ packageId: "websearch", sources: urls.map((url) => ({ url })) }) as never;
    expect(roundAddedNothing([outcome(["https://a.example/1"])], [outcome(["https://a.example/1"])])).toBe(true);
    expect(roundAddedNothing([outcome(["https://a.example/1"])], [outcome(["https://b.example/2"])])).toBe(false);
    // an empty first round gets one more try; a second empty round in a row ends it
    expect(roundAddedNothing([], [outcome([])])).toBe(false);
    expect(roundAddedNothing([outcome([])], [outcome([])])).toBe(true);
  });

  test("a research run reads at most 40 pages, 4 from one site, and none more from a site that refuses (the other sites are still read)", () => {
    const budget = newResearchBudget(false);
    for (let i = 0; i < RESEARCH_HOST_PAGES_MAX; i++) { expect(researchPageAllowed(budget, "one.example")).toBe(true); notePageRead(budget, "one.example"); }
    expect(researchPageAllowed(budget, "one.example")).toBe(false);
    for (let i = 0; i < RESEARCH_PAGES_MAX - RESEARCH_HOST_PAGES_MAX; i++) notePageRead(budget, `site${i}.example`);
    expect(researchPageAllowed(budget, "fresh.example")).toBe(false);
    const refused = newResearchBudget(false);
    noteDeclined(refused, "refuses.example");
    expect(researchPageAllowed(refused, "refuses.example")).toBe(false);
    expect(researchPageAllowed(refused, "other.example")).toBe(true);
  });

  test("the searches of a research turn come back as steps for an adult's reload, and for no one else", () => {
    const stored = JSON.stringify([
      { callId: "c1", packageId: "websearch", status: "succeeded", args: { expression: "V series cancelled why" }, sources: [{ site: "a.example", url: "https://a.example/x" }] },
      { callId: "c2", packageId: "websearch", status: "failed", args: { expression: "V series novel" } },
    ]);
    expect(researchStepsFor(stored, "adult")).toEqual([
      { call_id: "c1", package_id: "websearch", label: "V series cancelled why", state: "ok", sites: [{ host: "a.example", url: "https://a.example/x" }] },
      { call_id: "c2", package_id: "websearch", label: "V series novel", state: "error" },
    ]);
    expect(researchStepsFor(stored, "teen")).toBeUndefined();
    expect(researchStepsFor(JSON.stringify([JSON.parse(stored)[0]]), "adult")).toBeUndefined();
  });
});

describe("the reasoning room grows with the style so a long research answer is not cut off", () => {
  test("Thinking gets four times and Max twelve times the record's reasoning allowance; Instant keeps it", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    expect(base.thinking_budget_tokens_toggled).toBeGreaterThan(0);
    expect(budgetForStyle(base, "instant").thinking_budget_tokens_toggled).toBe(base.thinking_budget_tokens_toggled);
    expect(budgetForStyle(base, "thinking").thinking_budget_tokens_toggled).toBe(base.thinking_budget_tokens_toggled * 4);
    expect(budgetForStyle(base, "max").thinking_budget_tokens_toggled).toBe(base.thinking_budget_tokens_toggled * 12);
    expect(budgetForStyle(base, "max").reply_ceiling_tokens).toBe(base.reply_ceiling_tokens);
  });
});

describe("repeat queries, the web scope, and credits no source names", () => {
  test("a search that repeats an earlier one is not issued", async () => {
    await turn("owner", 4, { thinking: true, queries: ["V series cancelled why", "why V series cancelled", "V series novel sequel", "V series reboot"] });
    // the second is the first reworded (same words), so only three reach the search backend
    expect(searxQueries.length).toBe(3);
  });

  test("a research turn searches the web after its first round even when the model keeps choosing the offline library", async () => {
    await turn("owner", 3, { thinking: true, scope: "reference" });
    expect(searxQueries.length).toBe(2);
  });

  test("repeat detection reads words only", () => {
    expect(isRepeatQuery(["V series cancelled why"], "why V series cancelled")).toBe(true);
    expect(isRepeatQuery(["V series cancelled why"], "V series novel sequel")).toBe(false);
    expect(isRepeatQuery([], "anything")).toBe(false);
  });

  test("a sentence crediting a person no source or question named is dropped; supported credits stay", () => {
    const evidence = "The weekly show was produced by Pat Quill according to the network.";
    const answer = "It was produced by Pat Quill. It was created by Jane Roe. It ended after one season.";
    const checked = dropUnsupportedCredits(answer, evidence, "tell me about the show");
    expect(checked.dropped).toBe(1);
    expect(checked.text).toContain("Pat Quill");
    expect(checked.text).not.toContain("Jane Roe");
    expect(checked.text).toContain("ended after one season");
  });
});

describe("one question runs at most twelve searches", () => {
});

describe("research is bounded by the clock, and the round counts are only ceilings", () => {
  afterEach(() => __setResearchCapForTests(undefined));

  test("no new round starts at 70% of the cap, the cut-off is the cap, and Instant has neither", () => {
    const started = 1_000_000;
    expect(researchNoNewRound({ answerStyle: "thinking", startedAt: started }, started + 24_000)).toBe(false);
    expect(researchNoNewRound({ answerStyle: "thinking", startedAt: started }, started + 24_500)).toBe(true);
    expect(researchNoNewRound({ answerStyle: "max", startedAt: started }, started + 52_000)).toBe(false);
    expect(researchNoNewRound({ answerStyle: "max", startedAt: started }, started + 52_500)).toBe(true);
    expect(researchNoNewRound({ answerStyle: "instant", startedAt: started }, started + 999_000)).toBe(false);
    expect(researchCutAt({ answerStyle: "thinking", startedAt: started })).toBe(started + 35_000);
    expect(researchCutAt({ answerStyle: "max", startedAt: started })).toBe(started + 75_000);
    expect(researchCutAt({ answerStyle: "instant", startedAt: started })).toBeUndefined();
  });

  test("a Thinking turn past 70% of its cap after one slow search answers instead of searching again", async () => {
    __setResearchCapForTests({ thinking: 400, max: 400 });
    searxDelayMs = 500;
    const { result } = await turn("owner", 4, { thinking: true });
    expect(searxQueries.length).toBe(1);
    // the model wrote the answer (a phrasing round), not a dump of the search results
    expect(result.value.reply.text).toContain("It ended after one season");
  });

  test("the same turn with time to spare still uses its rounds", async () => {
    const { result } = await turn("owner", 4, { thinking: true });
    expect(searxQueries.length).toBe(4);
    expect(result.value.reply.text.length).toBeGreaterThan(0);
  });

  test("the first round plans with thinking, the later search rounds do not think, and the answering round does", async () => {
    const { requests } = await turn("owner", 4, { thinking: true });
    const asString = (r: ChatCompletionRequest) => JSON.stringify(r);
    const searching = requests.filter((r) => (r.tools?.length ?? 0) > 0 && r.tool_choice !== "none");
    expect(searching.length).toBeGreaterThan(1);
    expect(asString(searching[0]!)).toContain('"enable_thinking":true');
    for (const r of searching.slice(1)) expect(asString(r)).toContain('"enable_thinking":false');
    expect(asString(requests.at(-1)!)).toContain('"enable_thinking":true');
  });
});

// RESEARCH-NOTES-01 / RESEARCH-PIPELINE-01: a fact deep in a page reaches the answering round through the notes ledger and the analysis,
// on four different kinds of question; a Max question that could mean two things asks once; a Thinking one states its reading.
const TOPICS = [
  { name: "a TV show's end", queries: ["Harbor Lights television series cancelled", "Harbor Lights series ratings one season"], utterance: "why was the television series Harbor Lights cancelled after one season", fact: "Deep fact: the show ranked 57th of 77 shows that season, which ended it." },
  { name: "a medical question", queries: ["typical chest cold last adult", "chest cold duration adult cough"], utterance: "how long does a typical chest cold last in an adult", fact: "Deep fact: the usual course of a chest cold is 10 to 14 days with a cough that can linger." },
  { name: "a tax question", queries: ["employee deduct home office federal taxes", "home office deduction employee federal taxes"], utterance: "can an employee deduct a home office on their federal taxes", fact: "Deep fact: employees cannot claim the home office deduction for tax years 2018 through 2025." },
  { name: "a science question", queries: ["sea level rising faster some places", "sea level rising regional differences places others"], utterance: "why is sea level rising faster in some places than in others", fact: "Deep fact: the western Pacific has risen about three times the global average since 1993." },
];
/** A query writer that plans the first round with `plan`, then proposes each entry of `gaps` as a later round, then finds nothing new to search. */
const writerWithGaps = (plan: string[], gaps: string[][]) => {
  let calls = 0;
  return async () => {
    calls += 1;
    if (calls === 1) return JSON.stringify({ sub_questions: ["the key part"], queries: plan });
    return JSON.stringify({ queries: gaps[calls - 2] ?? [] });
  };
};
const longPage = (fact: string): string => `${"Opening material that says nothing useful about the question. ".repeat(170)}\n${fact}\n${"Closing material of no use either. ".repeat(60)}`;

describe("deep facts reach the answer through the notes, on four kinds of question", () => {
  for (const topic of TOPICS) {
  }

  test("an instant answer takes no notes and no analysis", async () => {
    let noteCalls = 0;
    __setNoteWriterForTests(async () => { noteCalls += 1; return null; });
    await turn("owner", 2, { utterance: TOPICS[0]!.utterance });
    expect(noteCalls).toBe(0);
  });
});

describe("a question that could mean two things", () => {
  const ambiguous = JSON.stringify({ subject: "a show", answer_type: "an explanation", must_contain: [], ambiguous: true, options: ["the 1984 series", "the 2009 series"], assumption: "I took this to mean the 1984 series." });
  const settled = JSON.stringify({ subject: "a show", answer_type: "an explanation", must_contain: [], ambiguous: false, options: [], assumption: "" });

  // RESEARCH-CLARIFY-02: the question is no longer Max-only; a Thinking research turn asks once too.
  test("Thinking asks once as well, researches nothing, and offers the readings", async () => {
    __setStageWritersForTests({ brief: async () => ambiguous });
    __setQueryWriterForTests(writerWithGaps(["Harbor Lights television series end", "Harbor Lights series ratings"], [["Harbor Lights network schedule decision"]]));
    const { result } = await turn("owner", 3, { thinking: true, utterance: "why did the television series Harbor Lights end" });
    expect(searxQueries.length).toBe(0);
    expect(result.value.reply.text).toContain("Before I research this, which one do you mean: the 1984 series or the 2009 series?");
  });

});

describe("the gap check ends the searching only when the writer itself finds nothing more to search", () => {
});

describe("the gap check holds the searching open while the evidence is thin (RESEARCH-FLOOR-01)", () => {
  const ASK = "why was the television series Harbor Lights cancelled after one season";
  const rich = async () => JSON.stringify({ kind: "reputable", notes: [1, 2, 3, 4].map((i) => ({ topic: `part ${i}`, note: `${"detail ".repeat(40)}${i}`.slice(0, 240), quote: "about the series", weight: 2 })) });
  const BRIEF = JSON.stringify({ subject: "the series", answer_type: "an explanation", must_contain: ["why it ended"], ambiguous: false, options: [], question: "", assumption: "" });
  const planThenNothing: Parameters<typeof __setQueryWriterForTests>[0] = async (prompt) => (prompt.includes("Searches already run:\n(none yet)") ? JSON.stringify({ sub_questions: ["why it ended"], queries: ["Harbor Lights television series cancelled"] }) : JSON.stringify({ queries: [] }));
  beforeEach(() => { refillPace = true; __setEvidenceFloorOffForTests(false); __setStageWritersForTests({ brief: async () => BRIEF, analysis: async () => null }); __setEntityPinForTests({ finder: async () => [], writer: async () => null }); });
  afterEach(() => { __setEvidenceFloorOffForTests(true); __setResearchCapForTests(undefined); });
});

describe("the pinned subject rides every research search (RESEARCH-PIN-01)", () => {
  const BRIEF = JSON.stringify({ subject: "the series", answer_type: "an explanation", must_contain: ["why it ended"], ambiguous: false, options: [], question: "", assumption: "" });
  const candidate = (title: string) => ({ title, snippet: `${title} snippet`, load: async () => ({ title, lead: `${title} is a show.`, sections: [], source: "library" as const }) });
});

describe("the pinned article is read whole by section and cited as a source (RESEARCH-BACKBONE-01)", () => {
  const BRIEF = JSON.stringify({ subject: "the series", answer_type: "an explanation", must_contain: ["why it ended"], ambiguous: false, options: [], question: "", assumption: "" });
  const FACT = "The show fell to 57th of 77 in the ratings and was cancelled in March 1985.";
  const article = {
    title: "Harbor (1984 television series)",
    lead: "Harbor is a show that aired for one season.",
    source: "library" as const,
    book: "wikipedia_en_all_maxi",
    path: "Harbor_(1984_TV_series)",
    sections: [
      { heading: "Premise", text: "premise filler. ".repeat(300) },
      { heading: "Reception", text: `${"ratings filler. ".repeat(500)}${FACT}` },
    ],
  };
});

describe("page reading skips a refusing site and the junk hosts, and goes on (RESEARCH-PAGES-01)", () => {
  const page = (url: string) => ({ type: "document" as const, file_id: "f", url, title: "A page", text: `Text of ${url}.`, chunks: [], links: [], sections: [] });
});

// One code path for every kind of subject (owner ruling 2026-11-01): the same pin, backbone and search rules run for each of these, with no branch
// on the topic. researchNoTopicWords.test.ts keeps topic words out of the source; this proves the path itself.
describe("the same research path handles every kind of subject", () => {
  const SUBJECTS = [
    { name: "medicine", utterance: "how long does a typical chest cold last in an adult", plan: "typical chest cold last adult", title: "Chest cold", heading: "Prognosis", fact: "Deep fact: the usual course of a chest cold is about three weeks.", keys: ["Chest", "cold"], years: [] as string[] },
    { name: "law and tax", utterance: "can an employee deduct a home office on their federal taxes", plan: "employee deduct home office federal taxes", title: "Home office deduction (United States)", heading: "Eligibility", fact: "Deep fact: an employee generally cannot deduct a home office under current federal rules.", keys: ["Home", "office"], years: [] },
    { name: "product comparison", utterance: "which is better for a small kitchen, the Alder 200 or the Birch 300 blender", plan: "Alder 200 Birch 300 blender small kitchen", title: "Alder 200 (blender)", heading: "Specifications", fact: "Deep fact: the Alder 200 is 18 centimeters wide and weighs two kilograms.", keys: ["Alder", "200"], years: [] },
    { name: "science", utterance: "why is sea level rising faster in some places than in others", plan: "sea level rising faster places others", title: "Sea level rise", heading: "Regional variation", fact: "Deep fact: land subsidence and ocean currents make the rise uneven between regions.", keys: ["Sea", "level"], years: [] },
    { name: "local history", utterance: "when was the Stonebridge covered bridge built and who paid for it", plan: "Stonebridge covered bridge built paid", title: "Stonebridge, Ohio", heading: "History", fact: "Deep fact: the covered bridge was built in 1868 and paid for by a county levy.", keys: ["Stonebridge"], years: [] },
    { name: "software how-to", utterance: "how do I roll back a database migration in the Quill framework", plan: "roll back database migration Quill framework", title: "Quill (2019 software framework)", heading: "Migrations", fact: "Deep fact: the rollback command reverses the most recent migration batch.", keys: ["Quill"], years: ["2019"] },
    { name: "a TV case", utterance: "why was the television series Harbor Lights cancelled after one season", plan: "Harbor Lights television series cancelled", title: "Harbor Lights (1984 television series)", heading: "Reception", fact: "Deep fact: ratings fell to 57th of 77 shows and the network cancelled it in March 1985.", keys: ["Harbor", "Lights"], years: ["1984"] },
  ];
  const BRIEF = (subject: string) => JSON.stringify({ subject, answer_type: "an explanation", must_contain: ["the key fact"], ambiguous: false, options: [], question: "", assumption: "" });

  for (const topic of SUBJECTS) {
  }
});

describe("names and facts no source gives are marked (RESEARCH-FABRICATION-01)", () => {
});

describe("every part the answer must cover is backed, read for once more, or said to be missing (RESEARCH-COVERAGE-01)", () => {
  const BRIEF = JSON.stringify({ subject: "the handbook", answer_type: "an explanation", must_contain: ["the key fact"], ambiguous: false, options: [], question: "", assumption: "" });
  const FACT2 = "Deep detail: the hearing was held in March 1999 and ended the matter.";
  const article = (withDetails: boolean) => ({
    title: "Alder (handbook)",
    lead: "Alder is a handbook.",
    source: "library" as const,
    book: "wikipedia_en_all_maxi",
    path: "Alder_(handbook)",
    sections: [
      { heading: "Overview", text: "overview filler. ".repeat(180) },
      ...(withDetails ? [{ heading: "Outcome", text: `${"outcome filler. ".repeat(100)}${FACT2}` }] : []),
    ],
  });
  const setup = (withDetails: boolean) => {
    __setStageWritersForTests({
      brief: async () => BRIEF,
      analysis: async () => JSON.stringify({ claims: [{ claim: "The handbook was reviewed.", status: "established", sources: [4] }], conflicts: [], gaps: [], guesses: [], parts: [{ part: "the key fact", covered: false }] }),
    });
    __setEntityPinForTests({ finder: async () => [{ title: "Alder (handbook)", snippet: "s", load: async () => article(withDetails) }, { title: "Other", snippet: "x", load: async () => null }], writer: async () => '{"pick": 1}' });
    __setBackboneWriterForTests(async () => '{"sections": [1]}');
    __setQueryWriterForTests(async (prompt) => (prompt.includes("Searches already run:\n(none yet)") ? JSON.stringify({ sub_questions: ["the key fact"], queries: ["handbook review published"] }) : JSON.stringify({ queries: [] })));
  };
  const lastInstruction = (requests: ChatCompletionRequest[]) => lastRequest(requests).messages.filter((m) => m.role === "user").at(-1)!.content!.toString();
});

// RESEARCH-NOTES-01: the page-notes writer is told the research cut-off, so no note call starts that could not finish before it.
describe("the research cut-off reaches the note writer", () => {
  afterEach(() => __setResearchCapForTests(undefined));
  const pageWithFact = (url: string) => ({ type: "document" as const, file_id: "f", url, title: "A page", text: longPage(TOPICS[0]!.fact), chunks: [], links: [], sections: [] });
  const withNotes = (cut: number | null) => {
    if (cut !== null) __setResearchCapForTests({ thinking: cut, max: cut });
    __setPageReaderForTests(async (url) => pageWithFact(url));
    __setQueryWriterForTests(writerWithGaps(["Harbor Lights television series cancelled"], []));
    __setStageWritersForTests({ brief: async () => JSON.stringify({ subject: "a show", answer_type: "an explanation", must_contain: ["the key fact"], ambiguous: false, options: [], assumption: "" }), analysis: async () => null });
  };
});

// RESEARCH-EMPTY-01: a planned search that returns no rows (or fails) is run once more, reworded, beside the round's other searches.
describe("an empty planned search is retried once, reworded", () => {
  afterEach(() => __setResearchCapForTests(undefined));
  const ASKED = "why was the television series Harbor Lights cancelled after one season, and what did the Visitor do next";
  const plan = (queries: string[]) => __setQueryWriterForTests(writerWithGaps(queries, []));

  test("the reword keeps the entity title and the lowercase topic words and drops the rare specifics", () => {
    expect(rewordEmptyQuery("Harbor Lights series Visitor sequel novel plot", null)).toBe("Harbor Lights series sequel novel");
    expect(rewordEmptyQuery("Harbor Lights 1984 series Visitor leader motive", "Harbor Lights 1984")).toBe("Harbor Lights 1984 series leader motive");
    expect(rewordEmptyQuery("Harbor Lights 1984 series sequel book plot", "Harbor Lights 1984 series")).toBe("Harbor Lights 1984 series sequel book");
    // nothing left to drop, nothing to reword
    expect(rewordEmptyQuery("Harbor Lights interview", "Harbor Lights")).toBeNull();
    expect(rewordEmptyQuery("Harbor Lights", "Harbor Lights")).toBeNull();
  });

  // The shape every live bench run showed: searches are paced (a burst of three, then one per six seconds), so the later searches of a
  // round meet the round's tool deadline. The cut search is a "failed / timed_out" outcome and the node's own signal is already aborted.
});
