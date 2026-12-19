// SENSITIVE-02: a card, bank or ID number in model-proposed outbound text is held behind a card naming the kind, and refused on a tainted turn.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { resetDb } from "./reset-db";
import { planMailWrite, type PlanMailWriteInput } from "@/lib/accounts/mailSend";
import type { LinkedAccountWire } from "@/lib/accounts/store";
import { browserOutboundPrompt, browserSensitiveRefused } from "@/lib/stack/browserTool";
import { guardOutboundText } from "@/lib/sensitiveGuard";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sendTelegramMessage } from "@/lib/telegramChannel";

const CARD = "4111 1111 1111 1111";
const ACCOUNT: LinkedAccountWire = {
  id: "acct-sens01", person_id: "person-sens", provider: "imap.example.com", account: "sens@example.com", label: "Mail sens",
  auth: "password", verbs: ["mail_read", "mail_send"], granted_scopes: [], status: "active",
  expires_at: null, last_checked_at: null, provenance: "Linked in Settings", hlc: "1:0:test",
};
const plan = (over: Partial<PlanMailWriteInput>): PlanMailWriteInput => ({
  args: { action: "draft", to: ["pippa@example.com"], subject: "Hello", body: "See you soon" },
  typedTexts: ["mail pippa@example.com"], replyAddressOf: () => undefined,
  actor: { id: "person-sens", role: "adult", band: "adult" }, context: [], accounts: [ACCOUNT],
  resumedYes: false, run: {}, mode: "do", ...over,
});

beforeEach(() => resetDb());

describe("mail", () => {
  test("a clean draft still saves without a card", () => {
    expect(planMailWrite(plan({})).kind).toBe("allow");
  });
  test("a draft carrying a card asks, naming the kind", () => {
    const r = planMailWrite(plan({ args: { action: "draft", to: ["pippa@example.com"], subject: "Hello", body: `Pay with ${CARD}` } }));
    expect(r.kind).toBe("ask");
    if (r.kind === "ask") expect(r.prompt).toInclude("a payment card number");
  });
  test("a send carrying a card names the kind on the card", () => {
    const r = planMailWrite(plan({ args: { action: "send", to: ["pippa@example.com"], subject: "Hello", body: `Card ${CARD}` } }));
    expect(r.kind).toBe("ask");
    if (r.kind === "ask") expect(r.prompt).toInclude("This carries a payment card number.");
  });
  test("on a tainted turn it is refused for draft and send", () => {
    for (const action of ["draft", "send"]) {
      const r = planMailWrite(plan({ context: [{ source: "page" }], args: { action, to: ["pippa@example.com"], subject: "Hello", body: `Card ${CARD}` } }));
      expect(r).toEqual({ kind: "never", reason: "sensitive_data" });
    }
  });
  test("a tainted turn with a 16-digit order number is not refused", () => {
    const r = planMailWrite(plan({ context: [{ source: "page" }], args: { action: "send", to: ["pippa@example.com"], subject: "Hello", body: "Order 1234567890123456" } }));
    expect(r.kind).toBe("ask");
  });
});

describe("browser typing", () => {
  const typeArgs = (text: string) => ({ action: "act", step: "type", ref: "e1", text });
  test("a card asks without taint and is refused with it", () => {
    expect(browserOutboundPrompt(typeArgs(CARD), { untrusted: false, private: false })).toInclude("a payment card number");
    expect(browserSensitiveRefused(typeArgs(CARD), { untrusted: false, private: false })).toBe(false);
    expect(browserSensitiveRefused(typeArgs(CARD), { untrusted: true, private: false })).toBe(true);
  });
  test("ordinary typing is untouched", () => {
    expect(browserOutboundPrompt(typeArgs("hello"), { untrusted: false, private: false })).toBeNull();
    expect(browserSensitiveRefused(typeArgs("hello"), { untrusted: true, private: true })).toBe(false);
  });
});

describe("guard", () => {
  test("never names the value", () => {
    const v = guardOutboundText({ text: `x ${CARD}`, tainted: true });
    expect(v.decision).toBe("never");
    if (v.decision !== "pass") expect(v.line).not.toInclude("4111");
  });
});

describe("telegram summary and gateway reply", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  test("the sent text is a held notice, never the number", async () => {
    __resetRateLimiterForTests();
    setHouseholdSettingValue("notifications.telegram.bot_token", "test-token");
    const bodies: string[] = [];
    globalThis.fetch = mock(async (_u: string, o?: { body?: string }) => { bodies.push(String(o?.body)); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    expect(await sendTelegramMessage("1", `Your card ${CARD} was charged`)).toBe(true);
    expect(bodies[0]).toInclude("held because it carries a payment card number");
    expect(bodies[0]).not.toInclude("4111");
    __resetRateLimiterForTests();
    await sendTelegramMessage("1", "Dinner is ready");
    expect(bodies[1]).toInclude("Dinner is ready");
  });
});
