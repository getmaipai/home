import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { parseWatchSentence } from "@/lib/parseWatchSentence";
import { addPersonalWatch, checkDuePersonalWatches, listPersonalWatches } from "@/lib/personalWatches";
import { linkAccount } from "@/lib/accounts/store";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

let people: BenchPeople;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

describe("watches said in words", () => {
  test("parses the requested mail watch sentence", () => {
    expect(parseWatchSentence("tell me if the school emails about Friday")).toEqual({ source: "mail", from: "the school", about: "Friday" });
  });

  test("a real turn asks for confirmation, then saves only for its speaker", async () => {
    const utterance = "tell me if the school emails about Friday";
    const call = [{ id: "watch-1", name: "assistant", args: JSON.stringify({ action: "watch_words", text: utterance }) }];
    const first = await withStub({ calls: (q) => q.tools?.some((t) => t.function.name === "assistant") ? call : undefined, reply: () => "Okay." }, () => runTurnNext(people.owner, "chat", utterance));
    expect(first.ok).toBe(true);
    if (!first.ok || first.kind !== "immediate") throw new Error("expected an immediate turn");
    expect(first.value.source).toBe("confirm");
    expect(first.value.reply.text.toLowerCase()).toContain("start a personal mail watch");
    expect(listPersonalWatches(people.owner.id)).toHaveLength(0);
    const second = await withStub({ calls: () => undefined, reply: () => "Done." }, () => runTurnNext(people.owner, "chat", "yes", { conversationId: first.value.conversation_id }));
    expect(second.ok).toBe(true);
    expect(listPersonalWatches(people.owner.id)).toHaveLength(1);
    
  });

  test("scheduled checks read only injected own data and send one private notice per finding", async () => {
    linkAccount(people.owner.id, { provider: "imap", account: "sage@example.test", secret: "secret", auth: "password", verbs: ["mail_read"], provenance: "test" });
    const id = addPersonalWatch(people.owner.id, { source: "mail", from: "the school", about: "Friday" })!;
    const watch = listPersonalWatches(people.owner.id)[0]!;
    // Noon the next day: watches only run in the daytime, so the real clock must not decide this test.
    const due = new Date(watch.nextCheckAt);
    const now = new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1, 12);
    const notices: unknown[] = [];
    await checkDuePersonalWatches({ now: () => now, openMail: (async () => ({ search: async () => [{ id: "m1", from: "Riverside School <office@example.com>", subject: "Friday update", date: "2026-12-21", unread: true }], close: async () => undefined })) as never, notify: (async (...args: unknown[]) => { notices.push(args); }) as never });
    expect(notices).toHaveLength(1);
    expect(listPersonalWatches(people.owner.id).find((row) => row.id === id)?.notices).toHaveLength(1);
    await checkDuePersonalWatches({ now: () => new Date(now.getTime() + 3 * 60 * 60_000), openMail: (async () => ({ search: async () => [{ id: "m1", from: "Riverside School <office@example.com>", subject: "Friday update", date: "2026-12-21", unread: true }], close: async () => undefined })) as never, notify: (async (...args: unknown[]) => { notices.push(args); }) as never });
    expect(notices).toHaveLength(1);
  });
});
