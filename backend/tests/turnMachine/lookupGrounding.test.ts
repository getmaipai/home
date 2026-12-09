// GROUNDED-ANSWERS-01 (docs/design/grounded-answers-2026-12-09.md): after a search, the held draft gets ONE schema-constrained verdict (its three
// most specific claims, each with a source number, a verbatim quote and whether the source is the exact subject). Code checks the quotes. A draft
// with an unbacked claim is re-asked once with tools on auto, then rewritten with tools off. The scripted engine below plays the live case: a
// quick search whose snippets cover only the Lite variant, and a reply that invents a port table.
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

const VERDICT = "Check your reply above against the numbered sources.";
const REASK = "Some claims in your previous reply are not backed by the sources";
const REWRITE = "are still not backed by the sources";
let people: BenchPeople;

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  // The guard does not depend on chat.search_assist: it stays at its default (shadow) in every test here.
  __setToolOfferOverridesForTests(["websearch"]);
});

afterEach(() => {
  __setToolOfferOverridesForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const webCall = (id: string, expression: string) => [{ id, name: "websearch", args: JSON.stringify({ expression }) }];
const lastContent = (request: ChatCompletionRequest) => String(request.messages.at(-1)?.content ?? "");
const isVerdict = (request: ChatCompletionRequest) => lastContent(request).includes(VERDICT);
const isReask = (request: ChatCompletionRequest) => lastContent(request).includes(REASK);
const isRewrite = (request: ChatCompletionRequest) => lastContent(request).includes(REWRITE);
const isPhrasing = (request: ChatCompletionRequest) => request.messages.some((m) => m.role === "tool") && !isVerdict(request) && !isReask(request) && !isRewrite(request);
const isInitial = (request: ChatCompletionRequest) => (request.tools?.length ?? 0) > 0 && !request.messages.some((m) => m.role === "tool");

// The live turn 1: snippets about the Lite variant's USB-C, and one that says the Wireless is hosted on a Raspberry Pi 4.
const ROWS = [
  { title: "Reachy Mini FAQ", url: "https://example.test/faq", snippet: "Common issues for Reachy Mini Lite and Wireless, covering the camera, microphone, servos, SSH and Wi-Fi." },
  { title: "Wireless System Services", url: "https://example.test/wireless", snippet: "Purpose and Scope: the autonomous Wireless deployment variant of Reachy Mini (hosted on a Raspberry Pi 4). These services manage the robot's lifecycle." },
  { title: "Reachy Mini Lite hardware", url: "https://example.test/lite", snippet: "Reachy Mini Lite connects to a computer through its USB-C port." },
];
const PORT_TABLE = "The Reachy Mini Wireless has two USB-A ports and one USB 3.0 port, all from its Raspberry Pi 4. [2][3]";
/** The citation mapper may add a closing period after a trailing [n]. */
const same = (reply: string, expected: string) => expect(reply.replace(/\.$/, "")).toBe(expected.replace(/\.$/, ""));
const verdict = (claims: { claim: string; source: number; quote: string; same_subject?: boolean; labeled_unverified?: boolean }[]) =>
  JSON.stringify({ claims: claims.map((c) => ({ same_subject: true, labeled_unverified: false, ...c })) });
const INVENTED = verdict([
  { claim: "two USB-A ports", source: 2, quote: "two USB-A ports and one USB 3.0 port" },
  { claim: "Lite USB-C", source: 3, quote: "connects to a computer through its USB-C port", same_subject: false },
]);
const HONEST = "The sources only show the Lite variant's USB-C port. I found no port list for the Wireless; anything more would be from memory and unverified. [3]";
const HONEST_VERDICT = verdict([
  { claim: "Lite uses USB-C", source: 3, quote: "connects to a computer through its USB-C port" },
  { claim: "no Wireless port list", source: 0, quote: "", labeled_unverified: true },
]);
const REWRITTEN = "From the sources: the Lite variant has a USB-C port, and the Wireless is hosted on a Raspberry Pi 4. Its port list is not in what I read; the rest is from memory and unverified.";

function searchRows(rows = ROWS) {
  const original = plugins.runPlugin;
  const asked: string[] = [];
  const spy = spyOn(plugins, "runPlugin").mockImplementation(async (id, ...rest) => {
    if (id !== "websearch") return original(id, ...rest);
    asked.push(String((rest[1] as { expression?: unknown })?.expression ?? ""));
    return { ok: true as const, status: 200 as const, value: { reply: { text: "Search found rows." }, data: { query: "q", rows } } } as never;
  });
  return { spy, asked };
}

/** One searched turn on a scripted engine. `verdicts` are served in order to the verdict calls; the rest follow the request's own kind. */
async function searchedTurn(opts: { draft: string; verdicts: string[]; reask?: string; reaskCalls?: { id: string; name: string; args: string }[]; rewrite?: string; rows?: typeof ROWS; question?: string }) {
  const { spy, asked } = searchRows(opts.rows);
  const queue = [...opts.verdicts];
  try {
    return await withStub({
      calls: (request) => (isReask(request) ? opts.reaskCalls : isInitial(request) ? webCall("c1", "reachy mini wireless usb port") : undefined),
      reply: (request) => (isVerdict(request) ? (queue.shift() ?? "no verdict") : isReask(request) ? (opts.reask ?? "") : isRewrite(request) ? (opts.rewrite ?? REWRITTEN) : opts.draft),
    }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", opts.question ?? "tell me about the usb port on the Reachy Mini wireless");
      expect(turn.ok).toBe(true);
      if (!turn.ok || turn.kind !== "immediate") throw new Error("expected an immediate result");
      const stored = db.select().from(conversationTurns).where(eq(conversationTurns.id, turn.value.turn_id)).get();
      return { reply: turn.value.reply.text, seen: [...seen], rules: JSON.parse(stored!.rules!) as string[], asked };
    });
  } finally {
    spy.mockRestore();
  }
}

describe("quote-backed support verdict", () => {
  test("the live port table: an invented answer is re-asked once, tools on auto, and no unlabeled USB-A is left", async () => {
    const turn = await searchedTurn({ draft: PORT_TABLE, verdicts: [INVENTED, HONEST_VERDICT], reask: HONEST });
    same(turn.reply, HONEST);
    expect(turn.reply).not.toContain("USB-A");
    const verdicts = turn.seen.filter(isVerdict);
    expect(verdicts).toHaveLength(2);
    expect(turn.seen.filter(isReask)).toHaveLength(1);
    expect(turn.seen.filter(isRewrite)).toHaveLength(0);
    // The verdict rides on the round's tools block with tools forbidden and a schema (cache-friendly, engine-native JSON).
    expect(verdicts[0]!.tool_choice).toBe("none");
    expect(verdicts[0]!.tools?.length ?? 0).toBeGreaterThan(0);
    expect((verdicts[0]!.response_format as { json_schema?: { name?: string } } | undefined)?.json_schema?.name).toBe("support_verdict");
    // The re-ask offers the tools again on auto, names the claim and says no page was read.
    const reask = turn.seen.find(isReask)!;
    expect(reask.tool_choice).toBe("auto");
    expect(lastContent(reask)).toContain("two USB-A ports");
    expect(lastContent(reask)).toContain("No page was read");
    expect(turn.asked).toHaveLength(1);
    expect(turn.rules).toContain("lookup.unsupported_answer");
  });

  test("an unquoted \"Model B [2]\" fails; the corrected reply that quotes the source passes", async () => {
    const rows = [{ title: "Wireless System Services", url: "https://example.test/wireless", snippet: "the autonomous Wireless deployment variant of Reachy Mini (hosted on a Raspberry Pi 4)." }];
    const turn = await searchedTurn({
      rows,
      question: "WRONG - its not a model b",
      draft: "It runs on a Raspberry Pi 4 Model B. [1]",
      verdicts: [verdict([{ claim: "Pi 4 Model B", source: 1, quote: "a Raspberry Pi 4 Model B" }]), verdict([{ claim: "hosted on a Pi 4", source: 1, quote: "hosted on a Raspberry Pi 4" }])],
      reask: "The source says the Wireless is hosted on a Raspberry Pi 4; it does not name a model. [1]",
    });
    expect(turn.reply).not.toContain("Model B");
    expect(turn.seen.filter(isReask)).toHaveLength(1);
    expect(turn.seen.filter(isRewrite)).toHaveLength(0);
  });

  test("a real quote from a sibling variant is not enough: the source must be the exact subject", async () => {
    const turn = await searchedTurn({
      draft: "The Wireless connects to a computer through its USB-C port. [3]",
      verdicts: [verdict([{ claim: "Wireless USB-C", source: 3, quote: "connects to a computer through its USB-C port", same_subject: false }]), HONEST_VERDICT],
      reask: HONEST,
    });
    same(turn.reply, HONEST);
    expect(turn.seen.filter(isReask)).toHaveLength(1);
  });

  test("a truly quoted answer passes with exactly one extra call and no re-ask", async () => {
    const draft = "The Wireless variant is hosted on a Raspberry Pi 4. [2]";
    const turn = await searchedTurn({ draft, verdicts: [verdict([{ claim: "hosted on a Pi 4", source: 2, quote: "hosted on a Raspberry Pi 4" }])] });
    same(turn.reply, draft);
    expect(turn.seen.filter(isVerdict)).toHaveLength(1);
    expect(turn.seen.filter(isPhrasing)).toHaveLength(1);
    expect(turn.seen.filter(isReask)).toHaveLength(0);
    expect(turn.seen.filter(isRewrite)).toHaveLength(0);
    expect(turn.rules).not.toContain("lookup.unsupported_answer");
  });

  test("a claim the reply itself labels as from memory does not fail it", async () => {
    const draft = "The Wireless is hosted on a Raspberry Pi 4. [2] From memory, and unverified: it probably has USB ports for the camera.";
    const turn = await searchedTurn({ draft, verdicts: [verdict([{ claim: "hosted on a Pi 4", source: 2, quote: "hosted on a Raspberry Pi 4" }, { claim: "USB for camera", source: 0, quote: "", labeled_unverified: true }])] });
    same(turn.reply, draft);
    expect(turn.seen.filter(isReask)).toHaveLength(0);
  });

  test("a judge that fails to give a verdict keeps the draft", async () => {
    for (const bad of ["I cannot check that.", "{\"claims\": \"none\"}", ""]) {
      const turn = await searchedTurn({ draft: PORT_TABLE, verdicts: [bad] });
      same(turn.reply, PORT_TABLE);
      expect(turn.seen.filter(isReask)).toHaveLength(0);
      expect(turn.seen.filter(isRewrite)).toHaveLength(0);
    }
  });

  test("still unbacked after the re-ask: one rewrite with tools off, and it is not judged again", async () => {
    const turn = await searchedTurn({ draft: PORT_TABLE, verdicts: [INVENTED, INVENTED, HONEST_VERDICT], reask: "It has two USB-A ports and one USB 3.0 port. [2]" });
    same(turn.reply, REWRITTEN);
    expect(turn.seen.filter(isVerdict)).toHaveLength(2);
    expect(turn.seen.filter(isReask)).toHaveLength(1);
    const rewrites = turn.seen.filter(isRewrite);
    expect(rewrites).toHaveLength(1);
    expect(rewrites[0]!.tool_choice).toBe("none");
    expect(lastContent(rewrites[0]!)).toContain("which exact subject");
  });

  test("when the model searches again on the re-ask, the new answer is judged once more and a second failure goes straight to the rewrite", async () => {
    const turn = await searchedTurn({
      draft: PORT_TABLE,
      verdicts: [INVENTED, INVENTED],
      reaskCalls: webCall("c2", "reachy mini wireless head board raspberry pi cm4"),
    });
    // The answer after the new search reads both searches once each (no replay of the first phrasing round).
    const second = turn.seen.filter(isVerdict)[1]!;
    expect(second.messages.filter((m) => m.role === "tool")).toHaveLength(2);
    expect(turn.asked).toHaveLength(2);
    expect(turn.seen.filter(isReask)).toHaveLength(1);
    expect(turn.seen.filter(isVerdict)).toHaveLength(2);
    expect(turn.seen.filter(isRewrite)).toHaveLength(1);
    same(turn.reply, REWRITTEN);
    expect(turn.rules).toContain("lookup.grounding_research");
  });

  test("a turn with no search pays for no verdict", async () => {
    await withStub({ calls: () => undefined, reply: () => "Hello there." }, async (seen) => {
      const turn = await runTurnNext(people.owner, "chat", "hi");
      expect(turn.ok).toBe(true);
      expect(seen.filter(isVerdict)).toHaveLength(0);
    });
  });
});
