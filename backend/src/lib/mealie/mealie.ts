import { z } from "zod";
import { instanceLanFetch, type ConnectorInstance, type InstanceDeps } from "@/lib/connectors/instances";

export type MealieResult = { ok: true; value: unknown } | { ok: false; kind: "not_configured" | "unreachable" | "unauthorized" | "bad_response" };
type MealieFailure = Extract<MealieResult, { ok: false }>;
const RecipesSchema = z.object({ items: z.array(z.object({ name: z.string(), slug: z.string(), totalTime: z.string().optional(), total_time: z.string().optional() })).optional() });
// MEAL-TO-LIST: one recipe's ingredient lines, as Mealie shows them.
const IngredientsSchema = z.object({ recipeIngredient: z.array(z.object({ display: z.string().nullish(), note: z.string().nullish(), originalText: z.string().nullish() })).default([]) });

export async function fetchMealieIngredients(instance: ConnectorInstance, slug: string, deps: InstanceDeps = {}): Promise<MealieResult> {
  const result = await get(instance, `/api/recipes/${encodeURIComponent(slug)}`, deps);
  if (!result.ok) return result;
  const parsed = IngredientsSchema.safeParse(result.value);
  if (!parsed.success) return { ok: false, kind: "bad_response" };
  return { ok: true, value: parsed.data.recipeIngredient.map((i) => (i.display || i.originalText || i.note || "").trim()).filter(Boolean) };
}

const PlanSchema = z.array(z.record(z.string(), z.unknown())).or(z.object({ items: z.array(z.record(z.string(), z.unknown())).optional() }));

async function get(instance: ConnectorInstance, path: string, deps: InstanceDeps): Promise<{ ok: true; value: unknown } | MealieFailure> {
  const connection = instanceLanFetch(instance, deps);
  if (!connection.ok) return { ok: false, kind: "not_configured" };
  const response = await connection.lanFetch(path, { headers: { Authorization: `Bearer ${connection.token}` } });
  if (!response.ok) return { ok: false, kind: "unreachable" };
  if (response.status === 401 || response.status === 403) return { ok: false, kind: "unauthorized" };
  if (response.status < 200 || response.status > 299 || response.truncated) return { ok: false, kind: "bad_response" };
  try { return { ok: true, value: JSON.parse(response.text) }; } catch { return { ok: false, kind: "bad_response" }; }
}

export async function fetchMealie(instance: ConnectorInstance, action: "plan" | "recipes", value?: string, deps: InstanceDeps = {}): Promise<MealieResult> {
  if (action === "recipes") {
    const result = await get(instance, `/api/recipes?search=${encodeURIComponent(value ?? "")}`, deps);
    if (!result.ok) return result;
    const parsed = RecipesSchema.safeParse(result.value);
    return parsed.success ? { ok: true, value: (parsed.data.items ?? []).slice(0, 10).map((r) => ({ name: r.name, slug: r.slug, total_time: r.totalTime ?? r.total_time ?? "" })) } : { ok: false, kind: "bad_response" };
  }
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7;
  const start = new Date(now); start.setDate(now.getDate() - mondayOffset);
  const end = new Date(start); end.setDate(start.getDate() + 6);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const result = await get(instance, `/api/households/mealplans?start_date=${day(start)}&end_date=${day(end)}`, deps);
  if (!result.ok) return result;
  const parsed = PlanSchema.safeParse(result.value);
  if (!parsed.success) return { ok: false, kind: "bad_response" };
  const rows = Array.isArray(parsed.data) ? parsed.data : parsed.data.items ?? [];
  return { ok: true, value: rows.map((row) => ({ date: row.date ?? row.entryDate ?? "", meal_type: row.entryType ?? row.meal_type ?? "", recipe: (row.recipe as { name?: string } | undefined)?.name ?? row.recipeName ?? "", slug: (row.recipe as { slug?: string } | undefined)?.slug ?? "" })) };
}
