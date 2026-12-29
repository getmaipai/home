// MAIL-READ-FOLLOWUP-01: exercise account-read follow-up through the turn machine.
import { createHash } from "node:crypto";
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
import { answerNode } from "@/lib/turnMachine/nodes/answer";
import type { TurnState } from "@/lib/turnMachine/contract";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { withStub } from "./toolHarness";
import { linkAccount, listAccounts } from "@/lib/accounts/store";
import { openMailIndex } from "@/lib/accounts/mailIndex";
import { dataDir } from "@/lib/paths";
import { __setSessionDepsForBench } from "@/lib/accounts/sessions";
import type { MailSession } from "@/lib/accounts/mailSession";
import type { CalendarSession } from "@/lib/accounts/calendarSession";
import * as plugins from "@/lib/plugins";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY } from "@/settings/integrationsUndoKeys";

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
  __setClaimJudgeForTests(undefined);
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

const call = (id: string, name: string, action: string, rest: Record<string, unknown> = {}) => ({ id, name, args: JSON.stringify({ action, ...rest }) });

describe("account read follow-up through the turn machine", () => {
  test("listing the senders can be followed by an unsubscribe that stops for a yes", async () => {
    const account = listAccounts(people.owner.id).find((item) => item.verbs.includes("mail_read"))!;
    const index = openMailIndex({ dataDir, personId: people.owner.id, accountId: account.id });
    index.upsert({ uid: 3, date: new Date().toISOString(), fromName: "Nova Garden Club", fromAddress: "news@example.com", subject: "Plant sale", unread: true, text: "Sale.", listId: "<garden.example.com>", listUnsubscribe: "<mailto:leave@example.com>" });
    index.close();
    __setSessionDepsForBench({ openImap: async () => ({ async search() { return []; }, async close() {} }) as unknown as MailSession });
    const offered: string[][] = [];
    let step = 0;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none") return undefined;
        const spec = request.tools?.find((t) => t.function.name === "mail_lists")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
        offered.push(spec?.properties?.action?.enum ?? []);
        const n = step++;
        if (n === 0) return [call("l", "mail_lists", "senders")];
        const id = /l[0-9a-f]{6}(?=\.)/.exec(JSON.stringify(request.messages.filter((m) => m.role === "tool")))?.[0];
        return n === 1 ? [call("u", "mail_lists", "unsubscribe", { ids: [id] })] : undefined;
      },
      reply: () => "Done.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Unsubscribe me from the Nova Garden Club mailing list");
      expect(offered[1]).toContain("unsubscribe");
      expect(result.ok && result.value.reply.text).toContain("leave@example.com");
      expect(result.ok && result.value.reply.text).toContain("Nothing will be sent until you say yes");
    });
  });

  test("an unsubscribe with a wrong id says why", async () => {
    __setSessionDepsForBench({ openImap: async () => ({ async search() { return []; }, async close() {} }) as unknown as MailSession });
    let step = 0;
    await withStub({
      calls: (request) => request.tool_choice !== "none" && step++ === 0 ? [call("u", "mail_lists", "unsubscribe", { ids: ["l000000"] })] : undefined,
      reply: () => "Done.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Unsubscribe me from the Nova Garden Club mailing list");
      expect(result.ok && result.value.reply.text).toContain("Your mailing lists changed since they were listed.");
    });
  });

  test("the first yes to an unsubscribe card is enough", async () => {
    const account = listAccounts(people.owner.id).find((item) => item.verbs.includes("mail_read"))!;
    const index = openMailIndex({ dataDir, personId: people.owner.id, accountId: account.id });
    index.upsert({ uid: 3, date: new Date().toISOString(), fromName: "Nova Garden Club", fromAddress: "news@example.com", subject: "Plant sale", unread: true, text: "Sale.", listId: "<garden.example.com>", listUnsubscribe: "<mailto:leave@example.com>" });
    index.close();
    __setSessionDepsForBench({ openImap: async () => ({ async search() { return []; }, async close() {} }) as unknown as MailSession });
    const offered: string[][] = [];
    const known = `l${createHash("sha256").update("news@example.com").digest("hex").slice(0, 6)}`;
    let AGAIN = -1;
    let step = 0;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none") return undefined;
        const spec = request.tools?.find((t) => t.function.name === "mail_lists")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
        offered.push(spec?.properties?.action?.enum ?? []);
        const n = step++;
        if (n === 0) return [call("l", "mail_lists", "senders")];
        const id = /l[0-9a-f]{6}(?=\.)/.exec(JSON.stringify(request.messages.filter((m) => m.role === "tool")))?.[0];
        return n === 1 || n === AGAIN ? [call(`u${n}`, "mail_lists", "unsubscribe", { ids: [id ?? known] })] : undefined;
      },
      reply: () => "Done.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Unsubscribe me from the Nova Garden Club mailing list");
      expect(offered[1]).toContain("unsubscribe");
      expect(result.ok && result.value.reply.text).toContain("leave@example.com");
      expect(result.ok && result.value.reply.text).toContain("Nothing will be sent until you say yes");
      if (!result.ok) return;
      const yes = await runTurnNext(people.owner, "chat", "Yes", { conversationId: result.value.conversation_id, ask_answer: { turn_id: result.value.turn_id, approved: true } });
      expect(yes.ok && yes.value.reply.text).not.toContain("until you say yes");
    });
  });

  test("a no to an unsubscribe card stays a no", async () => {
    const account = listAccounts(people.owner.id).find((item) => item.verbs.includes("mail_read"))!;
    const index = openMailIndex({ dataDir, personId: people.owner.id, accountId: account.id });
    index.upsert({ uid: 3, date: new Date().toISOString(), fromName: "Nova Garden Club", fromAddress: "news@example.com", subject: "Plant sale", unread: true, text: "Sale.", listId: "<garden.example.com>", listUnsubscribe: "<mailto:leave@example.com>" });
    index.close();
    __setSessionDepsForBench({ openImap: async () => ({ async search() { return []; }, async close() {} }) as unknown as MailSession });
    const offered: string[][] = [];
    const known = `l${createHash("sha256").update("news@example.com").digest("hex").slice(0, 6)}`;
    let AGAIN = -1;
    let step = 0;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none") return undefined;
        const spec = request.tools?.find((t) => t.function.name === "mail_lists")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
        offered.push(spec?.properties?.action?.enum ?? []);
        const n = step++;
        if (n === 0) return [call("l", "mail_lists", "senders")];
        const id = /l[0-9a-f]{6}(?=\.)/.exec(JSON.stringify(request.messages.filter((m) => m.role === "tool")))?.[0];
        return n === 1 || n === AGAIN ? [call(`u${n}`, "mail_lists", "unsubscribe", { ids: [id ?? known] })] : undefined;
      },
      reply: () => "Done.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Unsubscribe me from the Nova Garden Club mailing list");
      expect(offered[1]).toContain("unsubscribe");
      expect(result.ok && result.value.reply.text).toContain("leave@example.com");
      expect(result.ok && result.value.reply.text).toContain("Nothing will be sent until you say yes");
      if (!result.ok) return;
      const before = step;
      const no = await runTurnNext(people.owner, "chat", "No", { conversationId: result.value.conversation_id, ask_answer: { turn_id: result.value.turn_id, approved: false } });
      // Deny is answered by code: the model never gets to say chat cannot unsubscribe.
      expect(no.ok && no.value.reply.text).toBe("Okay, I won't. Nothing was done.");
      expect(step).toBe(before);
      AGAIN = step;
      const again = await runTurnNext(people.owner, "chat", "Unsubscribe me from the Nova Garden Club mailing list", { conversationId: result.value.conversation_id });
      expect(again.ok && again.value.reply.text).not.toContain("until you say yes");
      // A repeat is refused in words that never say Home cannot unsubscribe.
      expect(again.ok && again.value.reply.text).toBe("You said no to that earlier in this chat, so I haven't asked again.");
    });
  });

  test("a capped search can be read in one turn without an irrelevant completeness notice", async () => {
    const reads: string[] = [];
    const fake: MailSession = {
      async search() { return Array.from({ length: 75 }, (_, i) => ({ id: `srv-msg-${1000 + i}`, from: "ops@district.example", subject: "Field trip permission", date: `2026-12-${String(25 - Math.floor(i / 4)).padStart(2, "0")}`, unread: true, preview: "Please confirm the permission form by Friday." })); },
      async read(id) { reads.push(id); return { text: "Permission form is due Friday, December 25. The bus leaves at 8:15 AM.", truncated: false }; },
      async send() { throw new Error("unexpected send"); }, async saveDraft() { throw new Error("unexpected draft"); }, async deleteDraft() {}, async close() {},
    };
    __setSessionDepsForBench({ openImap: async () => fake });
    let step = 0;
    await withStub({
      calls: (request) => {
        if (request.tool_choice === "none") return undefined;
        const n = step++;
        return n === 0 ? [call("mail-search-1", "mail", "search", { text: "needs action this week" })]
          : n === 1 ? [call("mail-read-1", "mail", "read", { id: "m50" })] : undefined;
      },
      reply: () => "The district email says the permission form is due Friday, December 25, and the bus leaves at 8:15 AM.",
    }, async () => {
      __setClaimJudgeForTests(async (prompt) => prompt.includes('"found_calendar"') ? '{"effects":["found_calendar"]}' : '{"effects":[]}');
      const result = await runTurnNext(people.owner, "chat", "Triage this week's mail, say what needs action and by when");
      expect(result.ok && result.kind).toBe("immediate");
      expect(reads).toEqual(["srv-msg-1049"]);
      if (result.ok && result.kind === "immediate") {
        const saved = db.select({ outcomes: conversationTurns.outcomes }).from(conversationTurns).where(eq(conversationTurns.id, result.value.turn_id)).get();
        const outcomes = JSON.parse(saved?.outcomes ?? "[]") as Array<{ packageId: string; status: string; args?: { action?: string } }>;
        expect(outcomes.filter((o) => o.packageId === "mail").map((o) => o.args?.action)).toEqual(["search", "read"]);
        expect(outcomes.filter((o) => o.packageId === "mail").every((o) => o.status === "succeeded")).toBe(true);
        expect(result.value.reply.text).toContain("permission form is due Friday");
        expect(result.value.reply.text).not.toContain("Only the 50 newest mail matches were seen.");
        expect(result.value.reply.text).not.toContain("I did not look at your calendar");
      }
    });
  });

  test("a drafted reply claim after mail read without a draft receipt is still guarded", async () => {
    __setClaimJudgeForTests(async () => '{"effects":["drafted"]}');
    const result = await answerNode({
      mailAllowed: true,
      outcomes: [{ callId: "r", packageId: "mail", status: "succeeded", args: { action: "read" } }],
    } as unknown as TurnState, { kind: "model_text", text: "I drafted a reply for you." }, new AbortController().signal);
    expect(result.output.text).toContain("No draft was saved in your mail.");
  });

  test("an actual calendar claim without a calendar receipt is still replaced", async () => {
    __setClaimJudgeForTests(async () => '{"effects":["found_calendar"]}');
    await withStub({ calls: () => undefined, reply: () => "Your calendar has an appointment at 3 PM." }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Check my calendar, please.");
      expect(result.ok && result.kind).toBe("immediate");
      if (result.ok && result.kind === "immediate") expect(result.value.reply.text).toContain("I did not look at your calendar");
    });
  });

  test("a mail receipt excuses an appointment claim unless the reply names the calendar", async () => {
    const fake: MailSession = {
      async search() { return [{ id: "one", from: "a@example.test", subject: "Dentist", date: "2026-12-25", unread: true, preview: "Appointment Friday at 3." }]; },
      async read() { return { text: "Dentist Friday at 3 PM.", truncated: false }; },
      async send() { throw new Error("unexpected send"); }, async saveDraft() { throw new Error("unexpected draft"); }, async deleteDraft() {}, async close() {},
    };
    __setSessionDepsForBench({ openImap: async () => fake });
    __setClaimJudgeForTests(async () => '{"effects":["found_calendar"]}');
    let phase = 0;
    await withStub({
      calls: (request) => request.tool_choice === "none" ? undefined : phase++ === 0 ? [call("s", "mail", "search", { subject: "Dentist" })] : undefined,
      reply: () => "Your dentist appointment is Friday at 3 PM.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Find the dentist appointment in my mail");
      expect(result.ok && result.kind).toBe("immediate");
      if (result.ok && result.kind === "immediate") expect(result.value.reply.text).toContain("Your dentist appointment is Friday at 3 PM.");
    });
    __setClaimJudgeForTests(async () => '{"effects":["found_calendar"]}');
    phase = 0;
    await withStub({
      calls: (request) => request.tool_choice === "none" ? undefined : phase++ === 0 ? [call("s2", "mail", "search", { subject: "Dentist" })] : undefined,
      reply: () => "Your calendar and dentist appointment are Friday at 3 PM.",
    }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Find the dentist appointment in my mail");
      expect(result.ok && result.kind).toBe("immediate");
      if (result.ok && result.kind === "immediate") expect(result.value.reply.text).toContain("I did not look at your calendar");
    });
  });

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
        // Archive and the needs-action label stay offered: each stops for a yes naming the message. Send does not.
        expect(mailSpec?.properties?.action?.enum).toEqual(["search", "read", "archive", "needs_action"]);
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

