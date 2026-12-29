// MONEY-02: the money screen's own budgets, added and edited with a plain form. Same checks as the chat tool: the household
// has turned money on, the caller is an adult, and only their own rows. No chat tool writes a budget.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { speakerAgeBand } from "@/lib/ageBand";
import { moneyAllowed } from "@/lib/household/money";
import { listBudgets, saveBudget, spentThisMonth, type BudgetRow } from "@/lib/money/store";
import type { PersonRow } from "@/types";

export const moneyRoutes = apiRouter();

const REFUSED = "Budgets are not turned on for you. They are for adults, after an admin turns them on in Settings.";
const budgetSchema = z.object({ id: z.string(), category: z.string(), amount: z.number(), spent: z.number(), currency: z.string() });
const body = z.object({ category: z.string().trim().min(1).max(40), amount: z.number().min(0.01).max(10_000_000) }).strict();
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });
const refusals = errorResponses({ 401: "Not signed in", 403: REFUSED });
const allowed = (person: PersonRow): boolean => moneyAllowed({ actor: person, band: speakerAgeBand(person, new Date()), surfaceClass: "written", spoken: false, bare: false });
const view = (personId: string, row: BudgetRow) => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  return { id: row.id, category: row.category, amount: row.monthlyCents / 100, spent: spentThisMonth(personId, row.category, today) / 100, currency: row.currency };
};
const TAKEN = "You already have a budget with that name. Edit it, or use another name.";
const MISSING = "That budget is not there. Refresh the page and try again.";

moneyRoutes.openapi(createRoute({
  method: "get", path: "/budgets", tags: ["Money"], summary: "My monthly budgets", middleware: [requireAuth] as const,
  responses: { 200: json(z.array(budgetSchema), "The caller's own budgets with this month's spending."), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!allowed(person)) return context.json({ error: REFUSED }, 403);
  return context.json(listBudgets(person.id).map((row) => view(person.id, row)), 200);
});

moneyRoutes.openapi(createRoute({
  method: "post", path: "/budgets", tags: ["Money"], summary: "Add a monthly budget", middleware: [requireAuth] as const,
  request: { body: json(body, "The category and its monthly limit.") },
  responses: { 201: json(budgetSchema, "Added."), ...errorResponses({ 400: "Invalid budget", 409: TAKEN }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!allowed(person)) return context.json({ error: REFUSED }, 403);
  const { category, amount } = context.req.valid("json");
  const row = saveBudget(person.id, { category, monthlyCents: Math.round(amount * 100) });
  if (row === "taken" || row === "missing") return context.json({ error: TAKEN }, 409);
  return context.json(view(person.id, row), 201);
});

moneyRoutes.openapi(createRoute({
  method: "put", path: "/budgets/{id}", tags: ["Money"], summary: "Edit a monthly budget", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "budget-abc123"), body: json(body, "The category and its monthly limit.") },
  responses: { 200: json(budgetSchema, "Saved."), ...errorResponses({ 400: "Invalid budget", 404: MISSING, 409: TAKEN }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!allowed(person)) return context.json({ error: REFUSED }, 403);
  const { category, amount } = context.req.valid("json");
  const row = saveBudget(person.id, { id: context.req.valid("param").id, category, monthlyCents: Math.round(amount * 100) });
  if (row === "missing") return context.json({ error: MISSING }, 404);
  if (row === "taken") return context.json({ error: TAKEN }, 409);
  return context.json(view(person.id, row), 200);
});
