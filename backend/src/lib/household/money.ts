// MONEY-01: the `money` tool: a person's own budgets and expenses, on the hub only, with no bank connection. Off until the
// household turns it on (tools.money.enabled), adults only, never in a temporary chat. Reading runs at once; logging an
// expense always shows a card first and writes only on the person's yes.
import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { recordToolAudit } from "@/lib/toolAudit";
import { getHouseholdSettingValue } from "@/lib/settings";
import { isAdultBand } from "@/lib/audience";
import { runTaint } from "@/lib/accounts/taint";
import { MONEY_CURRENCY, addExpense, listBudgets, listExpenses, monthExpenses } from "@/lib/money/store";
import { claimHouseholdCall, householdCell, householdFail, householdOk, householdSurfaceOk, parkHouseholdCall, type HouseholdGateInput, type HouseholdRun, type HouseholdRunInput, type HouseholdTool } from "./registry";

export const MONEY_TOOL_ID = "money";
export const MONEY_ACTIONS = ["budgets", "expenses", "log"] as const;
const READ_ACTIONS = ["budgets", "expenses"] as const;
const ROWS = 20;

export function moneyAllowed(input: HouseholdGateInput): boolean {
  return input.temporary !== true && householdSurfaceOk(input) && getHouseholdSettingValue("tools.money.enabled") === true && isAdultBand(input.band);
}

const Args = z.object({
  action: z.enum(MONEY_ACTIONS),
  amount: z.number().positive().max(10_000_000).optional(),
  category: z.string().trim().min(1).max(40).optional(),
  note: z.string().trim().max(120).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict();

export function moneyToolSpec(input?: { actor: { id: string } }): ToolSpec {
  const names = input ? listBudgets(input.actor.id).slice(0, ROWS).map((budget) => householdCell(budget.category, 40)) : [];
  const budgets = names.length === 0 ? "" : ` Their budget categories: ${names.join(", ")}. When an expense belongs to one, use that exact name as the category.`;
  return {
    id: MONEY_TOOL_ID,
    description: "The person's own budgets and spending, kept on this hub. Read budgets or recent expenses, or log an expense. Logging asks first. No bank is connected." + budgets,
    args: { type: "object", required: ["action"], properties: {
      action: { type: "string", enum: [...MONEY_ACTIONS] },
      amount: { type: "number", description: "amount spent, for log" },
      category: { type: "string", maxLength: 40 },
      note: { type: "string", maxLength: 120 },
      date: { type: "string", maxLength: 10, description: "YYYY-MM-DD, default today" },
      since: { type: "string", maxLength: 10, description: "first day of the range for expenses, YYYY-MM-DD" },
      until: { type: "string", maxLength: 10, description: "last day of the range for expenses, YYYY-MM-DD" },
    }, additionalProperties: false },
  };
}

const money = (cents: number): string => new Intl.NumberFormat("en-US", { style: "currency", currency: MONEY_CURRENCY }).format(cents / 100);
const dayOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** True only for a YYYY-MM-DD that is on the calendar (not 02-30). */
const realDay = (day: string): boolean => {
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

function budgetLines(personId: string, today: string): { lines: string[]; rows: unknown[] } {
  const spent = new Map<string, { name: string; cents: number }>();
  for (const row of monthExpenses(personId, today)) {
    const key = row.category.toLowerCase();
    spent.set(key, { name: spent.get(key)?.name ?? row.category, cents: (spent.get(key)?.cents ?? 0) + row.amountCents });
  }
  const lines: string[] = [];
  const rows: unknown[] = [];
  for (const budget of listBudgets(personId)) {
    const used = spent.get(budget.category.toLowerCase())?.cents ?? 0;
    spent.delete(budget.category.toLowerCase());
    const left = budget.monthlyCents - used;
    lines.push(`${budget.category}: ${money(used)} of ${money(budget.monthlyCents)} spent this month, ${left >= 0 ? `${money(left)} left` : `${money(-left)} over`}.`);
    rows.push({ category: budget.category, limit: budget.monthlyCents / 100, spent: used / 100 });
  }
  for (const other of spent.values()) {
    lines.push(`${other.name}: ${money(other.cents)} spent this month, no budget set.`);
    rows.push({ category: other.name, spent: other.cents / 100 });
  }
  return { lines, rows };
}

export async function runMoneyTool(input: HouseholdRunInput, now = new Date()): Promise<HouseholdRun> {
  const action = typeof input.args.action === "string" && (MONEY_ACTIONS as readonly string[]).includes(input.args.action) ? input.args.action : "invalid";
  const done = (run: HouseholdRun, decision: "do" | "never" | "ask", count: number): HouseholdRun => {
    recordToolAudit({ personId: input.actor.id, tool: MONEY_TOOL_ID, action, decision, band: input.band, count });
    return run;
  };
  const refuse = (line: string, kind: "bad_arguments" | "found_nothing" = "found_nothing") =>
    done({ outcome: householdFail(MONEY_TOOL_ID, input.callId, line, kind, "rejected", action) }, "never", 0);
  const ok = (text: string, rows: unknown[], count: number) => done({ outcome: householdOk(MONEY_TOOL_ID, input.callId, text, action, { rows, taint: runTaint([{ source: "account" }], input.conversationTaint) }) }, "do", count);

  if (!moneyAllowed({ actor: input.actor, band: input.band, surfaceClass: "written", spoken: false, bare: false })) return refuse("Money is not available for this speaker.");
  const parsed = Args.safeParse(input.args);
  if (!parsed.success) return refuse("That money request was not valid. Say the amount, what it was for and, if not today, the date.", "bad_arguments");
  const args = parsed.data;
  const today = dayOf(now);
  const personId = input.actor.id;

  if (args.action === "budgets") {
    const { lines, rows } = budgetLines(personId, today);
    return ok(lines.length === 0 ? "No budgets or spending yet this month." : lines.join("\n"), rows, rows.length);
  }
  if (args.action === "expenses") {
    const { since, until } = args;
    if ([since, until].some((day) => day !== undefined && !realDay(day)) || (since !== undefined && until !== undefined && since > until)) return refuse("Those dates were not a valid range. Say the first and last day you mean.", "bad_arguments");
    const all = listExpenses(personId, since, until);
    const found = all.slice(0, ROWS);
    const period = since !== undefined && until !== undefined ? `, ${since} to ${until}` : since !== undefined ? `, since ${since}` : until !== undefined ? `, up to ${until}` : "";
    const summary = [`Total ${money(all.reduce((sum, row) => sum + row.amountCents, 0))} from ${all.length} ${all.length === 1 ? "expense" : "expenses"}${period}.`, ...(all.length > found.length ? [`Showing ${found.length} of ${all.length}.`] : [])];
    const lines = found.map((row) => `${row.spentOn} ${money(row.amountCents)} ${householdCell(row.category, 40)}${row.note ? ` (${householdCell(row.note, 120)})` : ""}`);
    const empty = period ? "No expenses logged in that period." : "No expenses logged yet.";
    const text = found.length === 0 ? empty : [...summary, ...lines].join("\n");
    return ok(text, found.map((row) => ({ date: row.spentOn, amount: row.amountCents / 100, category: row.category })), found.length);
  }

  const cents = args.amount === undefined ? 0 : Math.round(args.amount * 100);
  if (cents <= 0 || args.category === undefined) return refuse("I need the amount and what it was for.", "bad_arguments");
  const category = args.category;
  if (args.date !== undefined && (!realDay(args.date) || args.date > today)) return refuse("That day is not on the calendar, or it has not happened yet. Say the day you spent the money.", "bad_arguments");
  if (!input.callId.startsWith("resumed:")) {
    // The card shows the day; the parked label keeps it, so a yes after midnight still writes the day that was shown.
    const spentOn = args.date ?? today;
    parkHouseholdCall(MONEY_TOOL_ID, personId, input.args, spentOn, now.getTime());
    const budget = listBudgets(personId).find((row) => row.category.toLowerCase() === category.toLowerCase());
    const counts = budget ? `It counts against your ${budget.category} budget.` : "It counts against no budget.";
    const prompt = `Log ${money(cents)} for ${category} on ${spentOn}${args.note ? ` (${args.note})` : ""}? ${counts}`;
    return done({ outcome: householdFail(MONEY_TOOL_ID, input.callId, "Waiting for the person to confirm.", "unavailable", "rejected", action), parked: { prompt } }, "ask", 0);
  }
  const spentOn = claimHouseholdCall(MONEY_TOOL_ID, personId, input.args, now.getTime());
  if (spentOn === null) return refuse("I do not have that request any more. Ask again.");
  addExpense(personId, { category, amountCents: cents, spentOn, ...(args.note ? { note: args.note } : {}) }, now);
  return ok(`Logged ${money(cents)} for ${category} on ${spentOn}.`, [], 1);
}

export const moneyTool: HouseholdTool = {
  id: MONEY_TOOL_ID,
  benchRow: "money-tool",
  actions: MONEY_ACTIONS,
  readActions: READ_ACTIONS,
  allowed: moneyAllowed,
  spec: moneyToolSpec,
  run: (input) => runMoneyTool(input),
};
