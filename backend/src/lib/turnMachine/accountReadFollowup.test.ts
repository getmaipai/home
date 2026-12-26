import { describe, expect, test } from "bun:test";
import { accountReadOnlyTools, hasSuccessfulAccountRead, isAllowedAccountReadCall } from "./accountReadFollowup";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const outcome = (packageId: string, action: string, status: ToolExecutionOutcome["status"] = "succeeded"): ToolExecutionOutcome => ({
  packageId, args: { action }, status, callId: "call", via: "tool_call",
});

describe("read-only account follow-up", () => {
  test("only successful mail and calendar reads earn extra rounds", () => {
    for (const [tool, action] of [["mail", "search"], ["mail", "read"], ["mail", "who"], ["calendar", "list"], ["calendar", "free"]]) {
      expect(hasSuccessfulAccountRead([outcome(tool!, action!)])).toBe(true);
    }
    expect(hasSuccessfulAccountRead([outcome("mail", "search", "failed")])).toBe(false);
    expect(hasSuccessfulAccountRead([outcome("calendar", "add")])).toBe(false);
  });

  test("follow-up calls allow account reads only", () => {
    expect(isAllowedAccountReadCall("mail", { action: "read" })).toBe(true);
    expect(isAllowedAccountReadCall("mail", { action: "draft" })).toBe(false);
    expect(isAllowedAccountReadCall("calendar", { action: "change" })).toBe(false);
    expect(isAllowedAccountReadCall("websearch", { expression: "private" })).toBe(false);
  });

  test("retry rounds after an account read keep only account read tools", () => {
    const tools = [{ id: "mail" }, { id: "calendar" }, { id: "websearch" }, { id: "remind" }, { id: "assistant" }];
    expect(accountReadOnlyTools(tools).map((tool) => tool.id)).toEqual(["mail", "calendar"]);
  });
});
