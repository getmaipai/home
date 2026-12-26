// MAIL-READ-FOLLOWUP-01: exercise account-read follow-up through the turn machine.
import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { eq } from "drizzle-orm";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { withStub } from "./toolHarness";
import { linkAccount } from "@/lib/accounts/store";
import { __setSessionDepsForBench } from "@/lib/accounts/sessions";
import type { MailSession } from "@/lib/accounts/mailSession";
import type { CalendarSession } from "@/lib/accounts/calendarSession";
import * as plugins from "@/lib/plugins";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: BenchPeople;
beforeEach(() => {
  resetDb(); useDefaultScriptedStack();
  __resetThrottleForTests(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  linkAccount(people.owner.id, { provider: "imap.example.com", account: "sage@example.test", auth: "password", verbs: ["mail_read", "mail_send"], secret: "test-secret", provenance: "test" });
  linkAccount(people.owner.id, { provider: "caldav.example.com", account: "sage@example.test", auth: "password", verbs: ["calendar_read", "calendar_write"], secret: "test-secret", provenance: "test" });
});
afterEach(() => {
  __setSessionDepsForBench(null); __resetLlmSupervisorForTests(); __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const call = (id: string, name: string, action: string, rest: Record<string, unknown> = {}) => ({ id, name, args: JSON.stringify({ action, ...rest }) });

describe("account read follow-up through the turn machine", () => {
  test("an instant adult turn searches mail, reads mail, then answers", async () => {
    const mailCalls: string[] = [];
    const fake: MailSession = {
      async search() { mailCalls.push("search"); return [{ id: "m1", from: "a@example.test", subject: "Question", date: "2026-12-01", unread: true, preview: "Hello" }]; },
      async read() { mailCalls.push("read"); return { text: "The answer is 42.", truncated: false }; },
      async send() { throw new Error("unexpected send"); }, async saveDraft() { throw new Error("unexpected draft"); }, async deleteDraft() {}, async close() {},
    };
    const cal = { async calendars() { return [{ id: "c1", name: "Personal", readOnly: false }]; }, async list() { return []; }, async add() { throw new Error("unexpected add"); }, async change() { throw new Error("unexpected change"); }, async remove() { throw new Error("unexpected remove"); }, async applyUndo() {}, async rsvp() { throw new Error("unexpected rsvp"); }, async close() {} } as unknown as CalendarSession;
    __setSessionDepsForBench({ openImap: async () => fake, openCaldav: async () => cal });
    let index = 0;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none") return undefined;
        const step = index++;
        return step === 0 ? [call("s", "mail", "search", { subject: "Question" })] : step === 1 ? [call("r", "mail", "read", { id: "m1" })] : undefined;
      },
      reply: () => "Here is the answer from the account results.",
    }, async (seen) => {
      const result = await runTurnNext(people.owner, "chat", "Find the answer in my mail");
      expect(result.ok).toBe(true);
      expect(mailCalls).toEqual(["search", "read"]);
      expect(seen.filter((r) => r.tool_choice === "auto")).toHaveLength(3);
      if (result.ok && result.kind === "immediate") {
        const saved = db.select({ outcomes: conversationTurns.outcomes }).from(conversationTurns).where(eq(conversationTurns.id, result.value.turn_id)).get();
        const outcomes = JSON.parse(saved?.outcomes ?? "[]") as Array<{ packageId: string; args?: { action?: string } }>;
        expect(outcomes.filter((o) => o.packageId === "mail").map((o) => o.args?.action)).toEqual(["search", "read"]);
      }
    });
  });

  test("after a mail read, writes and web search are refused without a confirmation prompt", async () => {
    const actions: string[] = [];
    const fake: MailSession = {
      async search() { return [{ id: "m1", from: "a@example.test", subject: "Question", date: "2026-12-01", unread: true, preview: "Hello" }]; },
      async read() { return { text: "The answer is 42.", truncated: false }; },
      async send() { actions.push("send"); throw new Error("must not run"); }, async saveDraft() { throw new Error("must not run"); }, async deleteDraft() {}, async close() {},
    };
    const cal = { async calendars() { return [{ id: "c1", name: "Personal", readOnly: false }]; }, async list() { return []; }, async add() { actions.push("calendar-write"); throw new Error("must not run"); }, async change() { throw new Error("must not run"); }, async remove() { throw new Error("must not run"); }, async applyUndo() {}, async rsvp() { throw new Error("must not run"); }, async close() {} } as unknown as CalendarSession;
    __setSessionDepsForBench({ openImap: async () => fake, openCaldav: async () => cal });
    const original = plugins.runPlugin;
    const ran: string[] = [];
    const spy = spyOn(plugins, "runPlugin").mockImplementation(async (tool, ...rest) => { ran.push(tool); return original(tool, ...rest); });
    let index = 0;
    const proposed: string[][] = [];
    try {
      await withStub({
        calls: (request) => {
          if (request.tool_choice === "none") return undefined;
          const step = index++;
          if (step === 0) return [call("s", "mail", "search", { subject: "Question" })];
          if (step === 1) return [call("r", "mail", "read", { id: "m1" })];
          const refused = [call("x", "mail", "send", { to: ["x@example.test"], body: "hi" }), call("c", "calendar", "add", { title: "X", start: "2026-12-26T10:00", end: "2026-12-26T11:00" }), call("w", "websearch", "", { expression: "private" })];
          proposed.push(refused.map((item) => item.name));
          return refused;
        },
        reply: (request) => request.messages.some((m) => m.role === "tool") ? "Answer." : "Answer.",
      }, async (seen) => {
        const result = await runTurnNext(people.owner, "chat", "Read my mail then summarize it");
        expect(result.ok).toBe(true);
        expect(seen.some((r) => r.messages.some((m) => m.role === "tool"))).toBe(true);
        const followup = seen.find((r) => r.tool_choice === "auto" && r.messages.some((m) => m.role === "tool"));
        expect(followup?.tools?.map((t) => t.function.name)).not.toContain("websearch");
        expect(proposed).toEqual([["mail", "calendar", "websearch"]]);
        const mailSpec = followup?.tools?.find((t) => t.function.name === "mail")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
        const calendarSpec = followup?.tools?.find((t) => t.function.name === "calendar")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
        expect(mailSpec?.properties?.action?.enum).toEqual(["search", "read"]);
        expect(calendarSpec?.properties?.action?.enum).toEqual(["list", "free"]);
        expect(result.ok && result.kind).toBe("immediate");
        if (result.ok && result.kind === "immediate") {
          const saved = db.select({ outcomes: conversationTurns.outcomes }).from(conversationTurns).where(eq(conversationTurns.id, result.value.turn_id)).get();
          const outcomes = JSON.parse(saved?.outcomes ?? "[]") as Array<{ packageId: string; status: string; args?: { action?: string } }>;
          expect(outcomes.filter((o) => o.packageId === "mail").map((o) => o.args?.action)).toEqual(["search", "read"]);
        }
      });
      expect(actions).toEqual([]);
      expect(ran).not.toContain("websearch");
    } finally { spy.mockRestore(); }
  });

  test("a turn with no account read still has just one model tool round", async () => {
    let modelRounds = 0;
    await withStub({
      calls: (request) => { if (request.tool_choice === "auto") modelRounds++; return undefined; },
      reply: () => "Hello.",
    }, async (seen) => {
      const result = await runTurnNext(people.owner, "chat", "Say hello");
      expect(result.ok).toBe(true);
      expect(modelRounds).toBe(1);
      expect(seen.filter((r) => r.tool_choice === "auto")).toHaveLength(1);
    });
  });

  test("a real calendar read outcome retains args.action", async () => {
    const cal = { async calendars() { return [{ id: "c1", name: "Personal", readOnly: false }]; }, async list() { return []; }, async add() { throw new Error("unexpected add"); }, async change() { throw new Error("unexpected change"); }, async remove() { throw new Error("unexpected remove"); }, async applyUndo() {}, async rsvp() { throw new Error("unexpected rsvp"); }, async close() {} } as unknown as CalendarSession;
    __setSessionDepsForBench({ openCaldav: async () => cal });
    let sent = false;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none" || sent) return undefined;
        sent = true;
        return [call("c", "calendar", "list", { from: "2026-12-26", to: "2026-12-27" })];
      },
      reply: () => "Your calendar is clear.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Check my calendar for today");
      expect(result.ok && result.kind).toBe("immediate");
      if (result.ok && result.kind === "immediate") {
        const saved = db.select({ outcomes: conversationTurns.outcomes }).from(conversationTurns).where(eq(conversationTurns.id, result.value.turn_id)).get();
        const outcomes = JSON.parse(saved?.outcomes ?? "[]") as Array<{ packageId: string; args?: { action?: string } }>;
        expect(outcomes.filter((o) => o.packageId === "calendar").map((o) => o.args?.action)).toEqual(["list"]);
      }
    });
  });
});

