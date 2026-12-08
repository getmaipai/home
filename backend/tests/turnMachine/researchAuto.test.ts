// RESEARCH-AUTO-01: the model decides depth. A websearch call carrying depth "deep" on an eligible Instant turn
// promotes the turn to the Thinking style (four rounds) and re-enters the first model round, so the research
// pipeline runs exactly as for a picked Thinking turn. A teen, a child, a spoken or a bare turn ignores depth.
// One deep run per household at a time: a second concurrent deep request is downgraded to a quick search.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { useDefaultScriptedStack } from "../stackFixture";
import { addBenchTeen, createBenchPeople, startRecordingProxy, type BenchPeople } from "../../scripts/bench/conversationRunner";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setChatWindowContextForTests } from "@/lib/roleHealth";
import { __setPageReaderForTests, __resetSearchCacheForTests } from "@/lib/packageHost";import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { __setEvidenceFloorOffForTests, __setResearchCapForTests, claimDeepRun, releaseDeepRun, __setAutoDeepPromoteForTests, deepEligible, researchNoNewRound, researchCapMs, __resetDeepRunForTests } from "@/lib/turnMachine/research";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { __setQueryWriterForTests } from "@/lib/turnMachine/nodes/model";
import { __setNoteWriterForTests } from "@/lib/turnMachine/pageNotes";
import { __setStageWritersForTests } from "@/lib/turnMachine/researchPipeline";
import { __setEntityPinForTests } from "@/lib/turnMachine/entityPin";
import { __setBackboneWriterForTests } from "@/lib/turnMachine/backbone";

let people: BenchPeople;
let searx: ReturnType<typeof Bun.serve>;
let searxQueries: string[] = [];
let newSitesUntil = Infinity; // search number after which SearXNG repeats the earlier sites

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
];

beforeEach(() => {
  __setAutoDeepPromoteForTests(true);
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
  newSitesUntil = Infinity;
  __setClaimJudgeForTests(async () => '{"supported": true}');
  __setQueryWriterForTests(async () => null);
  __setEvidenceFloorOffForTests(true); // the scripted harness writes no notes, so every turn is thin; the floor's own tests switch it on
  __setNoteWriterForTests(async () => null);
  __setStageWritersForTests({ brief: async () => null, analysis: async () => null });
  __resetDeepRunForTests();
  searx = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname === "/config") return Response.json({ engines: [] });
      const q = url.searchParams.get("q") ?? "";
      searxQueries.push(q);
      const n = Math.min(searxQueries.length, newSitesUntil);
      return Response.json({ results: [1, 2, 3].map((i) => ({ title: `Page ${n}.${i} about ${q}`, url: `https://site${n}x${i}.example/page`, content: `Snippet ${n}.${i} for ${q}` })) });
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
  __resetDeepRunForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** Runs one turn against a model that wants to search `wantedRounds` times (a different query each round), then answers.
 * With `deep: true` its FIRST websearch call also carries args.depth "deep". */
async function turn(who: "owner" | "teen" | "child", wantedRounds: number, opts: { thinking?: boolean; max?: boolean; scope?: "reference" | "web"; queries?: string[]; perRound?: number; utterance?: string; reply?: string; deep?: boolean; spoken?: boolean; bare?: boolean } = {}) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  let made = 0; // searches the scripted model has asked for so far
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
      if (done >= wantedRounds) return undefined;
      const count = Math.min(opts.perRound ?? 1, wantedRounds - done);
      const calls = Array.from({ length: count }, (_, i) => ({
        id: `call-${done + i + 1}`,
        type: "function" as const,
        // depth rides the FIRST websearch call only, as the brief scripts it.
        function: { name: "websearch", arguments: JSON.stringify({ expression: (opts.queries ?? QUERIES)[done + i], scope: opts.scope ?? "web", ...(done + i === 0 && opts.deep ? { depth: "deep" } : {}) }) },
      }));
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

const answerStyleOf = (out: { result: { value: { stats?: unknown } } }): string | undefined => (out.result.value.stats as { answer_style?: string } | undefined)?.answer_style;

describe("the model's depth argument opens the research rounds", () => {
  test("deep gives four rounds", async () => {
    const { result } = await turn("owner", 9, { deep: true });
    expect(searxQueries.length).toBe(4);
    expect(result.value.reply.text.length).toBeGreaterThan(0);
    expect(answerStyleOf({ result })).toBe("thinking");

    // the same setup with no depth on the call stays a single quick search
    searxQueries = [];
    __resetSearchCacheForTests();
    const plain = await turn("owner", 9);
    expect(searxQueries.length).toBe(1);
    expect(answerStyleOf(plain)).toBeUndefined();

    // a teen, a child and a spoken turn ignore depth: one search each
    for (const [who, extra] of [["teen", {}], ["child", {}], ["owner", { spoken: true }]] as const) {
      searxQueries = [];
      __resetSearchCacheForTests();
      const minor = await turn(who, 9, { deep: true, ...extra });
      expect(searxQueries.length).toBe(1);
      expect(answerStyleOf(minor)).toBeUndefined();
    }
  });

  test("one deep run per household", async () => {
    // another turn holds the slot: this deep request is downgraded to a quick search, no error
    expect(claimDeepRun("other", Date.now())).toBe(true);
    const blocked = await turn("owner", 9, { deep: true });
    expect(searxQueries.length).toBe(1);
    expect(blocked.result.value.reply.text.length).toBeGreaterThan(0);

    // with the slot free the same turn takes its four rounds
    releaseDeepRun("other");
    searxQueries = [];
    __resetSearchCacheForTests(); // the hub's own search cache would answer the repeats without reaching SearXNG
    const free = await turn("owner", 9, { deep: true });
    expect(searxQueries.length).toBe(4);
    expect(answerStyleOf(free)).toBe("thinking");

    // a stale hold (over 180 s old) does not block
    expect(claimDeepRun("other", Date.now() - 200_000)).toBe(true);
    searxQueries = [];
    __resetSearchCacheForTests();
    const stale = await turn("owner", 9, { deep: true });
    expect(searxQueries.length).toBe(4);
    expect(stale.result.value.reply.text.length).toBeGreaterThan(0);
  });

  test("false deep bench", async () => {
    // routing guard: plain single-fact questions whose model calls carry no depth stay quick
    for (const utterance of ["what year was the Eiffel Tower finished", "how tall is Mount Everest", "who wrote Dune"]) {
      searxQueries = [];
      __resetSearchCacheForTests();
      const out = await turn("owner", 1, { utterance });
      expect(searxQueries.length).toBe(1);
      expect(answerStyleOf(out)).toBeUndefined();
    }
  });
});

// RESEARCH-AUTO-01 (escalation): a deep turn grows from four rounds to twelve only while the interim analysis still lists an
// uncovered part AND the fourth round found a new source. A picked Thinking turn never grows.
const PART = "why the series was cancelled";
function scriptResearch(uncovered: boolean): void {
  __setPageReaderForTests(async (url) => ({ type: "document", file_id: "f", url, title: "A page", text: `Text of ${url} about the series.`, chunks: [], links: [], sections: [] }));
  __setNoteWriterForTests(async (prompt) => {
    const m = prompt.match(/Text of \S+ about the series\./);
    return JSON.stringify({ kind: "reputable", notes: m ? [{ topic: PART, note: "The page says something.", quote: m[0], weight: 3 }] : [] });
  });
  __setStageWritersForTests({
    brief: async () => JSON.stringify({ subject: "the series", answer_type: "an explanation", must_contain: [PART], ambiguous: false, options: [], question: "", assumption: "" }),
    analysis: async () => JSON.stringify({ claims: [{ claim: "The page says something.", status: "established", sources: [1] }], conflicts: [], gaps: [], guesses: [], parts: [{ part: PART, covered: !uncovered }] }),
  });
  __setResearchCapForTests({ thinking: 600_000, max: 600_000 });
}

describe("a deep turn escalates from four rounds to twelve on evidence", () => {
  afterEach(() => { __setResearchCapForTests(undefined); });

  test("escalates to twelve", async () => {
    scriptResearch(true);
    const out = await turn("owner", 13, { deep: true });
    expect(searxQueries.length).toBe(12);
    expect(out.result.value.reply.text.length).toBeGreaterThan(0);
  });

  test("stays at four when covered", async () => {
    scriptResearch(false);
    await turn("owner", 13, { deep: true });
    expect(searxQueries.length).toBe(4);
  });

  test("stays at four when the last round adds nothing", async () => {
    scriptResearch(true);
    newSitesUntil = 3; // searches 4 and later return the sites searches 1 to 3 already gave
    await turn("owner", 13, { deep: true });
    expect(searxQueries.length).toBe(4);
  });

  test("a picked Thinking turn never escalates", async () => {
    scriptResearch(true);
    await turn("owner", 13, { thinking: true });
    expect(searxQueries.length).toBe(4);
  });
});

describe("a promoted deep turn runs on the longer research clock", () => {
  test("deep clock is the max cap", () => {
    const startedAt = Date.now() - 30_000;
    expect(researchNoNewRound({ answerStyle: "thinking", startedAt })).toBe(true);
    expect(researchNoNewRound({ answerStyle: "thinking", deepPromoted: true, startedAt })).toBe(false);
    expect(researchCapMs("thinking", true)).toBe(researchCapMs("max"));
    expect(researchCapMs("instant", true)).toBeUndefined();
    expect(researchCapMs("max", true)).toBeGreaterThan(researchCapMs("max")!);
  });
});

describe("the automatic Instant-to-Thinking upgrade is off by default", () => {
  test("an adult's Instant turn is never raised by a depth request", () => {
    __setAutoDeepPromoteForTests(false);
    expect(deepEligible({ answerStyle: "instant", band: "adult", surfaceClass: "written" })).toBe(false);
    __setAutoDeepPromoteForTests(true);
    expect(deepEligible({ answerStyle: "instant", band: "adult", surfaceClass: "written" })).toBe(true);
  });
});
