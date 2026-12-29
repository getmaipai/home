import type { ToolExecutionOutcome } from "@/lib/turnContext";

const READ_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  mail: new Set(["search", "read", "who"]),
  mail_lists: new Set(["senders", "vips", "rules_list"]),
  calendar: new Set(["list", "free"]),
};

export function isSuccessfulAccountRead(outcome: ToolExecutionOutcome): boolean {
  if (outcome.status !== "succeeded") return false;
  const allowed = READ_ACTIONS[outcome.packageId];
  return !!allowed && typeof outcome.args?.action === "string" && allowed.has(outcome.args.action);
}

export function hasSuccessfulAccountRead(outcomes: readonly ToolExecutionOutcome[]): boolean {
  return outcomes.some(isSuccessfulAccountRead);
}

const MAIL_SEARCH_MAX = 3;
export function accountReadFollowupMustEnd(outcomes: readonly ToolExecutionOutcome[]): boolean {
  const refusedRepeatOrBudget = outcomes.some((outcome) =>
    (outcome.packageId === "mail" || outcome.packageId === "calendar") && outcome.status === "failed" &&
    ["repeat_query", "loop_refused", "loop_ended", "search_budget", "budget"].includes(outcome.errorCode ?? ""));
  const mailSearches = outcomes.filter((outcome) => outcome.packageId === "mail" && outcome.args?.action === "search").length;
  return refusedRepeatOrBudget || mailSearches >= MAIL_SEARCH_MAX;
}

export function mailSearchFields(args: Record<string, unknown>): string[] {
  return (["from", "subject", "text", "since", "before"] as const).filter((field) => {
    const value = args[field];
    return typeof value === "string" ? value.trim().length > 0 : value !== undefined && value !== null;
  });
}

export function isAllowedAccountReadCall(tool: string, args: Record<string, unknown>): boolean {
  const allowed = READ_ACTIONS[tool];
  return !!allowed && typeof args.action === "string" && allowed.has(args.action);
}

/** The writes a follow-up round may still propose: each one stops for the person's yes to exactly what it will do, so
 * text in a mail they just read can ask but never act. */
const APPROVAL_GATED_ACTIONS: Readonly<Record<string, readonly string[]>> = { mail: ["archive", "needs_action"], mail_lists: ["unsubscribe"] };

export function isAllowedFollowupCall(tool: string, args: Record<string, unknown>): boolean {
  return isAllowedAccountReadCall(tool, args) || (typeof args.action === "string" && (APPROVAL_GATED_ACTIONS[tool]?.includes(args.action) ?? false));
}

export function accountReadOnlyTools<T extends { id: string }>(tools: readonly T[]): T[] {
  return tools.filter((tool) => ["list", "free", "search", "read", "who", "senders", "vips", "rules_list"].some((action) => isAllowedAccountReadCall(tool.id, { action })));
}
