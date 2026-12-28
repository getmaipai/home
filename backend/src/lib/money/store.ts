// MONEY-01: a person's own budgets and expenses, kept on the hub only. Amounts are whole cents so sums never drift.
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { db } from "@/db";
import { moneyBudgets, moneyExpenses } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newConversationTurnId } from "@/lib/id";

export const MONEY_CURRENCY = "USD";
export type ExpenseRow = typeof moneyExpenses.$inferSelect;
export type BudgetRow = typeof moneyBudgets.$inferSelect;

export const listBudgets = (personId: string): BudgetRow[] =>
  db.select().from(moneyBudgets).where(and(eq(moneyBudgets.personId, personId), isNull(moneyBudgets.deletedAt))).orderBy(moneyBudgets.category).all();

/** Newest first. `since` is a YYYY-MM-DD day. */
export const listExpenses = (personId: string, since = "0000-01-01"): ExpenseRow[] =>
  db.select().from(moneyExpenses).where(and(eq(moneyExpenses.personId, personId), isNull(moneyExpenses.deletedAt), gte(moneyExpenses.spentOn, since))).orderBy(desc(moneyExpenses.spentOn), desc(moneyExpenses.createdAt)).all();

/** One budget per category, matched without regard to case. */
export function setBudget(personId: string, category: string, monthlyCents: number, now = new Date()): void {
  const at = now.toISOString();
  const existing = listBudgets(personId).find((row) => row.category.toLowerCase() === category.toLowerCase());
  if (existing) db.update(moneyBudgets).set({ monthlyCents, updatedAt: at, hlc: nextHlc() }).where(eq(moneyBudgets.id, existing.id)).run();
  else db.insert(moneyBudgets).values({ id: `budget-${newConversationTurnId()}`, personId, category, monthlyCents, currency: MONEY_CURRENCY, createdAt: at, updatedAt: at, provenance: "chat", hlc: nextHlc() }).run();
}

export function addExpense(personId: string, input: { category: string; amountCents: number; note?: string; spentOn: string }, now = new Date()): void {
  db.insert(moneyExpenses).values({ id: `expense-${newConversationTurnId()}`, personId, category: input.category, amountCents: input.amountCents, currency: MONEY_CURRENCY, note: input.note ?? null, spentOn: input.spentOn, createdAt: now.toISOString(), provenance: "chat", hlc: nextHlc() }).run();
}
