import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { withStub } from "./toolHarness";
import * as plugins from "@/lib/plugins";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: BenchPeople;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  __setToolOfferOverridesForTests(["websearch"]);
});

afterEach(() => {
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const isSearchCall = (request: ChatCompletionRequest) => request.tool_choice === "required" && request.tools?.length === 1 && request.tools[0]?.function.name === "websearch";
const isPhrasing = (request: ChatCompletionRequest) => request.messages.some((message) => message.role === "tool");

function recordSearch() {
  const original = plugins.runPlugin;
  const queries: string[] = [];
  const spy = spyOn(plugins, "runPlugin").mockImplementation(async (id, ...rest) => {
    if (id !== "websearch") return original(id, ...rest);
    queries.push(String((rest[1] as { expression?: string }).expression));
    return {
      ok: true as const,
      status: 200 as const,
      value: {
        reply: { text: "Search found the real film record." },
        data: { query: "Die Hard Dracula", rows: [{ title: "Die Hard Dracula", url: "https://example.test/film", snippet: "A real film record." }] },
      },
    } as never;
  });
  return { spy, queries };
}

describe("explicit whole-message search command", () => {
  test("search it resolves the previous exchange through the query writer and phrases real results", async () => {
    const search = recordSearch();
    let conversationId: string | undefined;
    await withStub({
      calls: (request) => isSearchCall(request) ? undefined : undefined,
      reply: (request) => {
        if (isPhrasing(request)) return "The search found a real record for Die Hard Dracula. [1]";
        if (request.response_format) {
          expect(JSON.stringify(request.messages)).toContain("what is die hard dracula");
          return JSON.stringify({ expression: "Die Hard Dracula film" });
        }
        return "Die Hard Dracula is a film title.";
      },
    }, async () => {
      const first = await runTurnNext(people.owner, "chat", "what is die hard dracula");
      if (!first.ok || first.kind !== "immediate") throw new Error("expected first turn");
      conversationId = first.value.conversation_id;
      const second = await runTurnNext(people.owner, "chat", "search it", { conversationId });
      expect(second.ok).toBe(true);
      expect(search.queries).toEqual(["Die Hard Dracula film"]);
      if (!second.ok || second.kind !== "immediate") throw new Error("expected second turn");
      expect(second.value.reply.text).toContain("search found a real record");
    });
    search.spy.mockRestore();
  });

  test("sentence and substring mentions do not force a search", async () => {
    const search = recordSearch();
    await withStub({
      calls: () => undefined,
      reply: () => "I can answer from what I know.",
    }, async () => {
      for (const utterance of ["I searched it yesterday", "search it up and down the hall", "omg search it"]) {
        await runTurnNext(people.owner, "chat", utterance);
      }
      expect(search.queries).toEqual([]);
    });
    search.spy.mockRestore();
  });

  test("a child with web search off gets an honest model answer and makes no call", async () => {
    setHouseholdSettingValue("search.web.child_mode", "off");
    const search = recordSearch();
    await withStub({
      calls: () => undefined,
      reply: () => "I can't make a web lookup here, but I can answer from what I know.",
    }, async (seen) => {
      const result = await runTurnNext(people.child, "chat", "search it");
      expect(result.ok).toBe(true);
      expect(search.queries).toEqual([]);
      expect(seen.some((request) => request.tool_choice === "required" && request.tools?.some((tool) => tool.function.name === "websearch"))).toBe(false);
      if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate result");
      expect(result.value.reply.text).toContain("can't make a web lookup");
    });
    search.spy.mockRestore();
  });

  test("a query writer miss does not fall back to searching the command text", async () => {
    const search = recordSearch();
    await withStub({
      calls: () => undefined,
      reply: (request) => request.response_format ? "{}" : "I couldn't look that up, so I can only answer from what I know.",
    }, async (seen) => {
      const result = await runTurnNext(people.owner, "chat", "search it");
      expect(result.ok).toBe(true);
      expect(search.queries).toEqual([]);
      expect(seen.some((request) => request.messages.at(-1)?.content?.toString().includes("no web lookup happened"))).toBe(true);
    });
    search.spy.mockRestore();
  });
});
