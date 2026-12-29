// MONEY-01: a person's own budgets and expenses, kept on the hub only. Amounts are whole cents so sums never drift.
import { and, desc, eq, gte, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { moneyBudgets, moneyExpenses } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";

export const MONEY_CURRENCY = "USD";
export type ExpenseRow = typeof moneyExpenses.$inferSelect;
export type BudgetRow = typeof moneyBudgets.$inferSelect;

export const listBudgets = (personId: string): BudgetRow[] =>
  db.select().from(moneyBudgets).where(and(eq(moneyBudgets.personId, personId), isNull(moneyBudgets.deletedAt))).orderBy(moneyBudgets.category).all();

/** Newest first. `since` and `until` are YYYY-MM-DD days, both included. */
export const listExpenses = (personId: string, since = "0000-01-01", until = "9999-12-31"): ExpenseRow[] =>
  db.select().from(moneyExpenses).where(and(eq(moneyExpenses.personId, personId), isNull(moneyExpenses.deletedAt), gte(moneyExpenses.spentOn, since), lte(moneyExpenses.spentOn, until))).orderBy(desc(moneyExpenses.spentOn), desc(moneyExpenses.createdAt)).all();

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Every expense of the month `day` is in, and none of another month. */
export const monthExpenses = (personId: string, day: string): ExpenseRow[] => listExpenses(personId, `${day.slice(0, 7)}-01`, `${day.slice(0, 7)}-31`);

/** What this month's expenses in one category come to, in cents. */
export const spentThisMonth = (personId: string, category: string, today: string): number =>
  monthExpenses(personId, today).filter((row) => sameName(row.category, category)).reduce((sum, row) => sum + row.amountCents, 0);

/** Adds or edits one of the person's own budgets (the money screen). One budget per category, matched without regard to case. */
export function saveBudget(personId: string, input: { id?: string; category: string; monthlyCents: number }, now = new Date()): BudgetRow | "taken" | "missing" {
  const mine = listBudgets(personId);
  const current = input.id === undefined ? undefined : mine.find((row) => row.id === input.id);
  if (input.id !== undefined && !current) return "missing";
  if (mine.some((row) => row.id !== input.id && sameName(row.category, input.category))) return "taken";
  const at = now.toISOString();
  const id = current?.id ?? `budget-${newConversationTurnId()}`;
  if (current) db.update(moneyBudgets).set({ category: input.category, monthlyCents: input.monthlyCents, updatedAt: at, hlc: nextHlc() }).where(eq(moneyBudgets.id, id)).run();
  else db.insert(moneyBudgets).values({ id, personId, category: input.category, monthlyCents: input.monthlyCents, currency: MONEY_CURRENCY, createdAt: at, updatedAt: at, provenance: "screen", hlc: nextHlc() }).run();
  return listBudgets(personId).find((row) => row.id === id)!;
}

export function addExpense(personId: string, input: { category: string; amountCents: number; note?: string; spentOn: string }, now = new Date()): void {
  db.insert(moneyExpenses).values({ id: `expense-${newConversationTurnId()}`, personId, category: input.category, amountCents: input.amountCents, currency: MONEY_CURRENCY, note: input.note ?? null, spentOn: input.spentOn, createdAt: now.toISOString(), provenance: "chat", hlc: nextHlc() }).run();
}
