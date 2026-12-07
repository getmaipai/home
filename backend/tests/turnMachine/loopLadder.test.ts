// LOOP-LADDER-01, the wiring. What this file covers and how:
// (a) the note reaching the model: the tool node marks a sighted-for-the-third-time call with `loopNote` on its outcome, and the
//     composer puts LADDER_NOTE in that call's tool message (asserted through `toolResultMessages`, the production builder).
// (b) machine: an owner Thinking turn (four rounds) whose rounds keep repeating the same search call - same words, other case,
//     a trailing space - never runs more rounds or more searches than its budget, and still answers.
// (c) unit level: `ladderVerdict` refuses the fifth identical call. A full five-call machine run is not reachable inside the
//     four-round budget, so the counts are asserted through the exported helper the tool node uses, as the brief allows.
// (d) helper level: `ladderCheckFor` over a pre-seeded state refuses the next call after four identical outcomes, says "end"
//     when the last three counted outcomes were refusals, and resets on a landed write.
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
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { toolResultMessages } from "@/lib/composer";
import { LADDER_NOTE, ladderCheckFor, ladderVerdict, type LadderSourceOutcome } from "@/lib/agentRun/progress";

let people: BenchPeople;
let searx: ReturnType<typeof Bun.serve>;
let searxQueries: string[];

const UTTERANCE = "is the hub up";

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
  searxQueries = [];
  searx = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname === "/config") return Response.json({ engines: [] });
      const q = url.searchParams.get("q") ?? "";
      searxQueries.push(q);
      return Response.json({ results: [{ title: `Page about ${q}`, url: `https://site-${searxQueries.length}.example/page`, content: "A snippet" }] });
    },
  });
  setHouseholdSettingValue("search.searxng_url", `http://127.0.0.1:${searx.port}`);
  setHouseholdSettingValue("search.web_sources", ["searxng"]);
  __setPageReaderForTests(async (url) => ({ type: "document", file_id: "f", url, title: "A page", text: `Text of ${url}.`, chunks: [], links: [], sections: [] }));
  __setClaimJudgeForTests(async () => '{"supported": true}');
  __setQueryWriterForTests(async () => null);
  __setEvidenceFloorOffForTests(true);
  __setNoteWriterForTests(async () => null);
  __setStageWritersForTests({ brief: async () => null, analysis: async () => null });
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

/** One owner turn whose model calls `tool` once per round with `calls[round]`, then answers. */
async function turn(tool: string, calls: readonly unknown[], opts: { thinking?: boolean; reply?: string } = {}) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  let round = 0;
  const stub = startStubLlmServer(0, {
    scriptedChatReply: (request: ChatCompletionRequest) => {
      requests.push(request);
      return opts.reply ?? "The hub is up.";
    },
    scriptedToolCalls: (request: ChatCompletionRequest) => {
      if (!request.tools || request.tools.length === 0 || request.tool_choice === "none") return undefined;
      requests.push(request);
      __resetRateLimiterForTests();
      const args = calls[round];
      if (args === undefined) return undefined;
      round += 1;
      return [{ id: `call-${round}`, type: "function" as const, function: { name: tool, arguments: JSON.stringify(args) } }];
    },
  });
  const proxy = startRecordingProxy(stub.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try {
    const result = await runTurnNext(people.owner!, "chat", UTTERANCE, opts);
    if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate result");
    return { result, requests, rounds: round };
  } finally {
    proxy.stop();
    await stub.stop();
  }
}

const source = (overrides: Partial<LadderSourceOutcome> & { packageId: string }): LadderSourceOutcome => ({ status: "succeeded", args: { expression: "same words" }, ...overrides });
const seeded = (n: number, overrides: Partial<LadderSourceOutcome> = {}): LadderSourceOutcome[] =>
  Array.from({ length: n }, () => source({ packageId: "websearch", result: { reply: { text: "three results" } }, ...overrides }));
const machineOutcome = (overrides: Partial<ToolExecutionOutcome>): ToolExecutionOutcome => outcomeOf({ packageId: "websearch", callId: "c", args: { expression: "same words" }, status: "succeeded", ...overrides });

describe("LOOP-LADDER-01 in the turn machine", () => {
  test("(a) a noted call's tool message to the model carries the ladder's note, and only there", () => {
    // The tool node sets loopNote on the outcome of a third sighting; the composer renders it into that call's tool message.
    const noted = machineOutcome({ callId: "noted", loopNote: true, result: { reply: { text: "three results" }, actions: [] } });
    const plain = machineOutcome({ callId: "plain", result: { reply: { text: "three results" }, actions: [] } });
    const messages = toolResultMessages([noted, plain]);
    expect(messages.find((m) => m.tool_call_id === "noted")!.content).toContain(LADDER_NOTE);
    expect(messages.find((m) => m.tool_call_id === "plain")!.content).not.toContain(LADDER_NOTE);
  });

  test("(b) machine: a turn that keeps re-checking never runs more rounds or searches than its budget of four, and answers", async () => {
    __setToolOfferOverridesForTests(["websearch"]);
    // Four rounds of near-identical searches: same words, other case, a trailing space.
    const { result, rounds } = await turn("websearch", [{ expression: "same words", scope: "web" }, { expression: "Same Words ", scope: "web" }, { expression: "same  words", scope: "web" }, { expression: "SAME   WORDS", scope: "web" }, { expression: "same words", scope: "web" }], { thinking: true });
    expect(rounds).toBeLessThanOrEqual(4);
    expect(searxQueries.length).toBeLessThanOrEqual(4);
    expect(result.value.reply.text).toContain("The hub is up");
  });

  test("(c) unit level: the fourth identical call is noted, the fifth is refused", () => {
    const call = { tool: "uptime", args: { verbose: true } };
    const prior = (n: number) => Array.from({ length: n }, () => ({ ...call, status: "succeeded" as const, text: "up 3 days" }));
    expect(ladderVerdict(prior(2), call)).toEqual({ action: "note", repeats: 3 });
    expect(ladderVerdict(prior(4), call)).toEqual({ action: "refuse", repeats: 5 });
  });

  test("(d) ladderCheckFor over a seeded state: four identical outcomes refuse the next call, three refusals end the run, a landed write resets", () => {
    expect(ladderCheckFor({ outcomes: seeded(4) }, [], { tool: "websearch", args: { expression: "same words" } }).action).toBe("refuse");
    const refused = [...seeded(4), ...seeded(3, { status: "failed", result: undefined, errorCode: "loop_refused" })];
    expect(ladderCheckFor({ outcomes: refused }, [], { tool: "websearch", args: { expression: "same words" } }).action).toBe("end");
    // This round's own outcomes count too, so a repeat inside one round is seen.
    expect(ladderCheckFor({ outcomes: seeded(2) }, seeded(1), { tool: "websearch", args: { expression: "same words" } }).repeats).toBe(4);
    expect(ladderCheckFor({ outcomes: [...seeded(4), { packageId: "send_message", status: "succeeded", args: {} }] }, [], { tool: "websearch", args: { expression: "same words" } }).action).toBe("run");
  });
});
