// RUN-FINAL-01, the wiring: when a turn's tool rounds stop, the machine runs ONE final answer-only step
// (tool_choice "none") that keeps the previous request's tool list byte for byte and builds on its
// messages; a tool call the model writes in that step is refused in code and never reaches the search
// backend; and a final step that fails or writes nothing gets a reply written by CODE from the turn's
// audit rows (summaryFromOutcomes), never raw error text, for adult written turns that ran a tool.
// The harness is researchTiers.test.ts's: the real machine, a scripted model over HTTP, a fake SearXNG.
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
import { __setPageReaderForTests, __resetSearchCacheForTests } from "@/lib/packageHost";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { __setEvidenceFloorOffForTests } from "@/lib/turnMachine/research";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { __setQueryWriterForTests } from "@/lib/turnMachine/nodes/model";
import { __setNoteWriterForTests } from "@/lib/turnMachine/pageNotes";
import { __setStageWritersForTests } from "@/lib/turnMachine/researchPipeline";
import { SUMMARY_LEAD_LINE } from "@/lib/agentRun/summary";
import { answerNode } from "@/lib/turnMachine/nodes/answer";
import type { ToolExecutionOutcome, TurnState } from "@/lib/turnMachine/contract";
import { FAILURE_COPY, failureLine } from "@/lib/generationFailure";

const SIGNAL = new AbortController().signal;

let people: BenchPeople;
let searx: ReturnType<typeof Bun.serve>;
let searxQueries: string[];

const UTTERANCE = "the 1980s TV series V only had one season, tell me why the series was cancelled and what happened after";
const QUERIES = ["V 1980s series season", "V series cancelled why", "V series creator interview plans", "V series novel sequel", "V series reboot"];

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
  __setClaimJudgeForTests(async () => '{"supported": true}');
  __setQueryWriterForTests(async () => null);
  __setEvidenceFloorOffForTests(true);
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
      const n = searxQueries.length;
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
  searx.stop(true);
  __setPageReaderForTests(null);
  __setChatWindowContextForTests(undefined);
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** The final answer-only step of a turn whose model stopped searching early carries no tools at all
 * (only a budget-exhausted turn gets the explicit `tool_choice: "none"`); either way it holds the tool
 * results and asks for no call. */
const isFinalStep = (request: ChatCompletionRequest) => request.tool_choice === "none" || ((request.tools?.length ?? 0) === 0 && request.messages.some((m) => m.role === "tool"));

/** Runs one turn against a model that searches `wantedRounds` times, then answers. `callOnNone` makes it
 * keep writing a websearch call even on the final answer-only step; `failFinalNone` makes that final
 * step come back EMPTY (the stub sends no text); `reply` overrides the scripted answer text. */
async function turn(who: "owner" | "teen", wantedRounds: number, opts: { thinking?: boolean; callOnNone?: boolean; failFinalNone?: boolean; reply?: string } = {}) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  let made = 0;
  const stub = startStubLlmServer(0, {
    // The stub consults scriptedToolCalls on EVERY request, so this records each one exactly once.
    scriptedToolCalls: (request) => {
      requests.push(request);
      if (isFinalStep(request)) {
        // A call written on the final step anyway: the ordinary shape, id marked so a reader can tell.
        if (opts.callOnNone) return [{ id: "call-late", type: "function" as const, function: { name: "websearch", arguments: JSON.stringify({ expression: "V series late thought" }) } }];
        return undefined;
      }
      if (!request.tools || request.tools.length === 0) return undefined;
      __resetRateLimiterForTests(); // Home's own search pace would make this scripted run wait seconds per round
      if (made >= wantedRounds) return undefined;
      made += 1;
      return [{ id: `call-${made}`, type: "function" as const, function: { name: "websearch", arguments: JSON.stringify({ expression: QUERIES[made - 1] ?? `V series extra ${made}`, scope: "web" }) } }];
    },
    scriptedChatReply: (request) => (opts.failFinalNone && isFinalStep(request) ? "" : opts.reply ?? "It ended after one season [1] and the creator said more was planned [3]."),
  });
  const proxy = startRecordingProxy(stub.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try {
    const result = await runTurnNext(people[who]!, "chat", UTTERANCE, opts);
    if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate result");
    return { result, requests };
  } finally {
    proxy.stop();
    await stub.stop();
  }
}

describe("the final answer-only step (RUN-FINAL-01)", () => {
  test("the final step keeps the prefix and the tool list", async () => {
    // A plain owner turn that searched once: the tool round is the request right before the final step,
    // and the final step must start with that request's messages and carry its tools byte for byte.
    const one = await turn("owner", 1);
    expect(searxQueries.length).toBe(1);
    const finalOne = one.requests.at(-1)!;
    expect(finalOne.tool_choice).toBe("none");
    const previousOne = one.requests.at(-2)!;
    expect(JSON.stringify(finalOne.tools)).toBe(JSON.stringify(previousOne.tools));
    expect(finalOne.messages.length).toBeGreaterThan(previousOne.messages.length);
    expect(finalOne.messages.slice(0, previousOne.messages.length)).toEqual(previousOne.messages);
    // An owner thinking:true turn that takes all four rounds: the final step still carries the tools
    // block of the round before it byte for byte (JSON.stringify equal), and its messages grow from the
    // same stored base message every request in the turn starts from. This already passes as written;
    // it is locked in here. (Each later round re-renders the search transcript fresh after that base,
    // with its own nudge, so the byte-stable prefix between rounds is the base itself.)
    const four = await turn("owner", 9, { thinking: true });
    expect(searxQueries.length).toBe(4);
    const final = four.requests.at(-1)!;
    expect(final.tool_choice).toBe("none");
    const previous = four.requests.at(-2)!;
    expect(JSON.stringify(final.tools)).toBe(JSON.stringify(previous.tools));
    expect(final.messages[0]).toEqual(previous.messages[0]);
    expect(four.result.value.reply.text.length).toBeGreaterThan(0);
  });

  test("a call in the final step is refused in code", async () => {
    const { result, requests } = await turn("owner", 9, { thinking: true, callOnNone: true });
    // Only the four tool rounds reached the fake SearXNG; the final step's own call grew nothing.
    expect(searxQueries.length).toBe(4);
    const finals = requests.filter(isFinalStep);
    expect(finals.length).toBeGreaterThan(0);
    expect(result.value.reply.text.trim().length).toBeGreaterThan(0);
  });

  test("a failed final step is summarized by code from the audit rows", async () => {
    const { result } = await turn("owner", 9, { thinking: true, failFinalNone: true });
    expect(searxQueries.length).toBe(4);
    const text = result.value.reply.text;
    expect(text.trim().length).toBeGreaterThan(0);
    // Built by code from this turn's audit rows: the fixed lead line, then the found pages by title and
    // site, at most eight lines in all (so the fourth search's pages fall below the cap).
    expect(text).toContain(SUMMARY_LEAD_LINE);
    expect(text).toContain("Page 1.1 about V 1980s series season");
    expect(text).toContain("site1x1.example");
    expect(text).toContain("Page 3.1 about V series creator interview plans");
    expect(text.split("\n").length).toBeLessThanOrEqual(9); // the lead line plus at most 8 entry lines
    // Never raw error text or detail.
    expect(text).not.toContain("chat model unavailable");
  });

  test("a turn with no outcomes keeps today's model_failed line, and a teen's turn does too", async () => {
    // Direct at the node (the minimal-state pattern answer.test.ts uses): model_failed with no outcomes
    // keeps today's fixed failure line, and a teen's failing final step keeps the minor line, not the list.
    const adultNoOutcomes = await answerNode({ plan: { age_band: "adult" }, planBasis: { surfaceClass: "written" }, outcomes: [] } as unknown as TurnState, { kind: "model_failed", failure: "other" }, SIGNAL);
    expect(adultNoOutcomes.output.text).toBe(FAILURE_COPY.other.adult);
    const searchOutcomes = [{ callId: "c1", packageId: "websearch", status: "succeeded", via: "tool", sources: [{ id: "s1", kind: "web_result", title: "A page", url: "https://example.com/x" }] }] as unknown as ToolExecutionOutcome[];
    const teenFailed = await answerNode({ plan: { age_band: "teen" }, planBasis: { surfaceClass: "written" }, outcomes: searchOutcomes } as unknown as TurnState, { kind: "model_failed", failure: "other" }, SIGNAL);
    expect(teenFailed.output.text).toBe(failureLine("other", true));
    // And through the machine: a teen's turn whose final step comes back empty keeps its own line.
    const teen = await turn("teen", 9, { thinking: true, failFinalNone: true });
    expect(teen.result.value.reply.text).not.toContain(SUMMARY_LEAD_LINE);
    expect(teen.result.value.reply.text.trim().length).toBeGreaterThan(0);
  });
});
