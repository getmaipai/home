import { describe, expect, test } from "bun:test";
import { accountReadFollowupMustEnd, accountReadOnlyTools, hasSuccessfulAccountRead, isAllowedAccountReadCall, isAllowedFollowupCall, mailSearchFields } from "./accountReadFollowup";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const outcome = (packageId: string, action: string, status: ToolExecutionOutcome["status"] = "succeeded"): ToolExecutionOutcome => ({
  packageId, args: { action }, status, callId: "call", via: "tool_call",
});

describe("read-only account follow-up", () => {
  test("only successful mail and calendar reads earn extra rounds", () => {
    for (const [tool, action] of [["mail", "search"], ["mail", "read"], ["mail", "who"], ["mail_lists", "senders"], ["calendar", "list"], ["calendar", "free"]]) {
      expect(hasSuccessfulAccountRead([outcome(tool!, action!)])).toBe(true);
    }
    expect(hasSuccessfulAccountRead([outcome("mail", "search", "failed")])).toBe(false);
    expect(hasSuccessfulAccountRead([outcome("calendar", "add")])).toBe(false);
  });

  test("follow-up calls allow account reads only", () => {
    expect(isAllowedAccountReadCall("mail", { action: "read" })).toBe(true);
    expect(isAllowedAccountReadCall("mail_lists", { action: "senders" })).toBe(true);
    expect(isAllowedAccountReadCall("mail_lists", { action: "rules_list" })).toBe(true);
    expect(isAllowedAccountReadCall("mail_lists", { action: "unsubscribe" })).toBe(false);
    expect(isAllowedAccountReadCall("mail", { action: "draft" })).toBe(false);
    expect(isAllowedAccountReadCall("calendar", { action: "change" })).toBe(false);
    expect(isAllowedAccountReadCall("websearch", { expression: "private" })).toBe(false);
  });

  test("a follow-up may propose archive and unsubscribe, which ask first, and no other write", () => {
    expect(isAllowedFollowupCall("mail_lists", { action: "unsubscribe" })).toBe(true);
    expect(isAllowedFollowupCall("mail", { action: "archive" })).toBe(true);
    // Search, then mark: the follow-up round keeps the second approval-gated mail write.
    expect(isAllowedFollowupCall("mail", { action: "needs_action" })).toBe(true);
    for (const [tool, action] of [["mail", "send"], ["mail", "draft"], ["mail_lists", "rule_add"], ["mail_lists", "vip_add"], ["calendar", "change"]]) {
      expect(isAllowedFollowupCall(tool!, { action })).toBe(false);
    }
    expect(isAllowedFollowupCall("websearch", {})).toBe(false);
  });

  test("retry rounds after an account read keep only account read tools", () => {
    const tools = [{ id: "mail" }, { id: "calendar" }, { id: "websearch" }, { id: "remind" }, { id: "assistant" }];
    expect(accountReadOnlyTools([...tools, { id: "mail_lists" }]).map((tool) => tool.id)).toEqual(["mail", "calendar", "mail_lists"]);
  });

  test("a refused repeat or budget call ends account searching", () => {
    for (const errorCode of ["loop_refused", "loop_ended", "search_budget"]) {
      expect(accountReadFollowupMustEnd([outcome("mail", "search"), { ...outcome("mail", "search", "failed"), errorCode }])).toBe(true);
    }
    expect(accountReadFollowupMustEnd([outcome("mail", "search", "failed")])).toBe(false);
  });

  test("three mail searches end the follow-up and diagnostics expose field names only", () => {
    expect(accountReadFollowupMustEnd([outcome("mail", "search"), outcome("mail", "search"), outcome("mail", "search")])).toBe(true);
    expect(mailSearchFields({ from: "a@b.test", subject: "private subject", text: "secret", since: "2026-01-01", before: "2026-02-01" })).toEqual(["from", "subject", "text", "since", "before"]);
  });
});
