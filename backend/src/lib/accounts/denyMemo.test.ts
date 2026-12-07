// DENY-MEMO-01: a deny is remembered for the conversation by argument hash and target; a timeout is not a deny;
// a parked ask expires.
import { beforeEach, expect, test } from "bun:test";
import { DENY_TTL_MS, PARK_TTL_MS, askParked, denyHash, isDenied, parkAsk, recordAskAnswer, resetDenyMemo } from "./denyMemo";

const T0 = 1_800_000_000_000;
const SEND = { to: ["a@example.com"], subject: "Hi", body: "Lunch?" };

beforeEach(() => resetDenyMemo());

test("the hash ignores key order and differs by tool, args and target", () => {
  expect(denyHash("mail", { b: 2, a: 1 })).toBe(denyHash("mail", { a: 1, b: 2 }));
  expect(denyHash("mail", { a: 1 })).not.toBe(denyHash("mail", { a: 2 }));
  expect(denyHash("mail", { a: 1 })).not.toBe(denyHash("calendar", { a: 1 }));
  expect(denyHash("mail", { a: 1 }, "acct-1")).not.toBe(denyHash("mail", { a: 1 }, "acct-2"));
});

test("a deny is remembered: the same ask in the same conversation is refused without a new card", () => {
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, now: T0 })).toBe(false);
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "denied", now: T0 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: { ...SEND }, now: T0 + 1000 })).toBe(true);
});

test("a different argument, target, tool or conversation is not blocked", () => {
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, target: "acct-1", outcome: "denied", now: T0 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: { ...SEND, body: "Dinner?" }, target: "acct-1", now: T0 })).toBe(false);
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, target: "acct-2", now: T0 })).toBe(false);
  expect(isDenied({ conversationId: "c1", tool: "calendar", args: SEND, target: "acct-1", now: T0 })).toBe(false);
  expect(isDenied({ conversationId: "c2", tool: "mail", args: SEND, target: "acct-1", now: T0 })).toBe(false);
});

test("a timeout or an expired ask is NOT a deny", () => {
  parkAsk({ conversationId: "c1", tool: "mail", args: SEND, now: T0 });
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "timed_out", now: T0 + 5000 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + 6000 })).toBe(false);
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "expired", now: T0 + 7000 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + 8000 })).toBe(false);
  expect(askParked({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + 8000 })).toBe(false);
});

test("a parked ask expires", () => {
  parkAsk({ conversationId: "c1", tool: "mail", args: SEND, now: T0 });
  expect(askParked({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + PARK_TTL_MS - 1 })).toBe(true);
  expect(askParked({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + PARK_TTL_MS + 1 })).toBe(false);
});

test("a deny lapses after its TTL, and a later approval clears it", () => {
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "denied", now: T0 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + DENY_TTL_MS + 1 })).toBe(false);
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "denied", now: T0 });
  recordAskAnswer({ conversationId: "c1", tool: "mail", args: SEND, outcome: "approved", now: T0 + 10 });
  expect(isDenied({ conversationId: "c1", tool: "mail", args: SEND, now: T0 + 20 })).toBe(false);
});

test("wiring: the ask answer records a deny only on an explicit no, and policy checks the memo", async () => {
  const next = await Bun.file(new URL("../turnMachine/turnNext.ts", import.meta.url)).text();
  const policy = await Bun.file(new URL("../turnMachine/nodes/policy.ts", import.meta.url)).text();
  expect(next).toContain("recordAskAnswer(");
  expect(next).toMatch(/outcome:\s*askAnswer\.approved\s*\?\s*"approved"\s*:\s*"denied"/);
  expect(policy).toContain("isDenied(");
  expect(policy).toContain("parkAsk(");
});
