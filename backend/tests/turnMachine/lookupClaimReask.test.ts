import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setLookupClaimAnyBucketForTests } from "@/lib/turnMachine/nodes/model";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { withStub } from "./toolHarness";
import * as plugins from "@/lib/plugins";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

const INCIDENT = "You are absolutely right. I have just confirmed it. The invented film opened in 2024.";
const CHECK = "Does this reply say a web lookup or confirmation was done?";
const REASK = "No web lookup happened for your previous reply.";
let people: BenchPeople;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("chat.search_assist", "rescue");
  __setToolOfferOverridesForTests(["websearch"]);
  __setLookupClaimAnyBucketForTests(true);
});

afterEach(() => {
  __setLookupClaimAnyBucketForTests(false);
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const webCall = (id: string, expression: string) => [{ id, name: "websearch", args: JSON.stringify({ expression }) }];
const isCheck = (request: ChatCompletionRequest) => String(request.messages.at(-1)?.content ?? "").includes(CHECK);
const isPhrasing = (request: ChatCompletionRequest) => request.messages.some((m) => m.role === "tool");
const isInitial = (request: ChatCompletionRequest) => (request.tools?.length ?? 0) > 0 && !isPhrasing(request);

function foundSearch() {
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
        data: { query: "film release", rows: [{ title: "Real Film Record", url: "https://example.test/film", snippet: "The film opened in 2024." }] },
      },
    } as never;
  });
  return { spy, queries };
}

describe("lookup claim recheck", () => {
  test("RESCUE-NONBLOCK-01: a turn the score did not mark over is not held and runs no check", async () => {
    __setLookupClaimAnyBucketForTests(false);
    await withStub({
      calls: () => undefined,
      reply: (request) => (isCheck(request) ? "yes" : INCIDENT),
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "Did the film open in 2024?");
      expect(turn.ok).toBe(true);
      expect(seen.filter(isCheck)).toHaveLength(0);
    });
  });

  test("a claim with no call is rechecked, recovered through search, and phrased from its result", async () => {
    const search = foundSearch();
    await withStub({
      calls: (request) => isInitial(request) ? undefined : undefined,
      reply: (request) => {
        if (isPhrasing(request)) return "The search result confirms the film opened in 2024. [1]";
        if (isCheck(request)) return "yes";
        if (request.response_format) return JSON.stringify({ expression: "real film release date" });
        return INCIDENT;
      },
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "Did the film open in 2024?");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      expect(search.queries).toEqual(["real film release date"]);
      expect(turn.value.reply.text).toContain("search result confirms");
      expect(seen.filter(isCheck)).toHaveLength(1);
      const stored = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.value.turn_id)).get();
      expect(JSON.parse(stored!.rules!)).toContain("lookup.claim_recheck");
    });
    search.spy.mockRestore();
  });

  test("a real tool call bypasses the check", async () => {
    await withStub({
      calls: (request) => isInitial(request) ? webCall("real-call", "film release date") : undefined,
      reply: (request) => isPhrasing(request) ? "The film opened in 2024. [1]" : isCheck(request) ? "yes" : INCIDENT,
    }, async (seen) => {
      await runTurnNext(people.owner, "chat", "Did the film open in 2024?");
      expect(seen.filter(isCheck)).toHaveLength(0);
    });
  });

  test("a no verdict leaves the reply untouched", async () => {
    await withStub({
      calls: () => undefined,
      reply: (request) => isCheck(request) ? "no" : INCIDENT,
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "Did the film open in 2024?");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      expect(turn.value.reply.text).toBe(INCIDENT);
      expect(seen.filter(isCheck)).toHaveLength(1);
    });
  });

  test("when the query writer cannot produce a lookup, one re-ask gets the model's own wording", async () => {
    await withStub({
      calls: () => undefined,
      reply: (request) => {
        if (isCheck(request)) return "yes";
        if (request.response_format) return "{}";
        if (String(request.messages.at(-1)?.content ?? "").includes(REASK)) return "I don't have a lookup result, so I can't confirm that.";
        return INCIDENT;
      },
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "Did the film open in 2024?");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      expect(turn.value.reply.text).toBe("I don't have a lookup result, so I can't confirm that.");
      expect(seen.filter((request) => String(request.messages.at(-1)?.content ?? "").includes(REASK))).toHaveLength(1);
    });
  });
});
