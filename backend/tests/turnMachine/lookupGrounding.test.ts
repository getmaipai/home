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
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { withStub } from "./toolHarness";
import * as plugins from "@/lib/plugins";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

const CHECK = "Do the search results support this reply?";
const REASK = "The search results do not support your previous reply.";
const BENT = "Die Hard Dracula is a fan description for Bram Stoker's novel.";
const HONEST = "The search found nothing relevant about that, so I am unsure; from memory I cannot place it.";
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
});

afterEach(() => {
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const webCall = (id: string, expression: string) => [{ id, name: "websearch", args: JSON.stringify({ expression }) }];
const isCheck = (request: ChatCompletionRequest) => String(request.messages.at(-1)?.content ?? "").includes(CHECK);
const isPhrasing = (request: ChatCompletionRequest) => request.messages.some((m) => m.role === "tool");
const isInitial = (request: ChatCompletionRequest) => (request.tools?.length ?? 0) > 0 && !isPhrasing(request);
const reasked = (request: ChatCompletionRequest) => String(request.messages.at(-1)?.content ?? "").includes(REASK);

function rowsSearch(rows: { title: string; url: string; snippet: string }[]) {
  const original = plugins.runPlugin;
  return spyOn(plugins, "runPlugin").mockImplementation(async (id, ...rest) => {
    if (id !== "websearch") return original(id, ...rest);
    return { ok: true as const, status: 200 as const, value: { reply: { text: "Search found rows." }, data: { query: "q", rows } } } as never;
  });
}

describe("lookup grounding check", () => {
  test("an answer the rows do not support is re-asked once and says nothing relevant was found", async () => {
    const spy = rowsSearch([{ title: "Lucy Westenra", url: "https://example.test/lucy", snippet: "Lucy Westenra is a character in Dracula." }]);
    await withStub({
      calls: (request) => (isInitial(request) ? webCall("c1", "die hard dracula") : undefined),
      reply: (request) => (isCheck(request) ? "no" : reasked(request) ? HONEST : BENT),
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "what is die hard dracula");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      expect(turn.value.reply.text).toBe(HONEST);
      expect(seen.filter(isCheck)).toHaveLength(1);
      expect(seen.filter(reasked)).toHaveLength(1);
      const stored = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.value.turn_id)).get();
      expect(JSON.parse(stored!.rules!)).toContain("lookup.unsupported_answer");
    });
    spy.mockRestore();
  });

  test("a supported answer is left untouched", async () => {
    const spy = rowsSearch([{ title: "Real Film Record", url: "https://example.test/film", snippet: "The film opened in 2024." }]);
    await withStub({
      calls: (request) => (isInitial(request) ? webCall("c1", "film release date") : undefined),
      reply: (request) => (isCheck(request) ? "yes" : "The film opened in 2024. [1]"),
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "When did the film open?");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      expect(turn.value.reply.text).toContain("opened in 2024");
      expect(seen.filter(isCheck)).toHaveLength(1);
      expect(seen.filter(reasked)).toHaveLength(0);
      const stored = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.value.turn_id)).get();
      expect(JSON.parse(stored!.rules!)).not.toContain("lookup.unsupported_answer");
    });
    spy.mockRestore();
  });
});
