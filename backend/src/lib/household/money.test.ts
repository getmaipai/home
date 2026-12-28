// MONEY-01: the money tool: local budgets and expenses, a card before anything is written, adults by default, and the first to give way on a full turn.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import { listExpenses } from "@/lib/money/store";
import { resetDb } from "../../../tests/reset-db";
import { resolveTurnBudget, withTurnToolGates } from "../turnMachine/budget";
import { moneyTool, moneyAllowed } from "./money";
import { HOUSEHOLD_TOOLS, allowedHouseholdIds, householdActionKind } from "./index";

function person(role = "adult"): { id: string; role: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return { id, role };
}
const gate = (actor: { id: string; role: string }, band = "adult", extra: object = {}) => ({ actor, band, surface: "chat", surfaceClass: "written", spoken: false, bare: false, ...extra }) as never;
const run = (actor: { id: string; role: string }, args: Record<string, unknown>, o: { callId?: string; band?: string } = {}) =>
  moneyTool.run({ actor: actor as never, band: o.band ?? "adult", args, callId: o.callId ?? "c1", run: {}, context: [], approved: false });
const said = (r: Awaited<ReturnType<typeof run>>) => r.outcome.result?.reply?.text ?? r.outcome.userMessage ?? "";
const on = () => expect(setHouseholdSettingValue("tools.money.enabled", true).ok).toBe(true);

beforeEach(() => resetDb());

describe("offer", () => {
  test("off until the household turns money on, then adults only by default", () => {
    const adult = person();
    expect(moneyAllowed(gate(adult))).toBe(false);
    on();
    expect(moneyAllowed(gate(adult))).toBe(true);
    expect(moneyAllowed(gate(person("teen"), "teen"))).toBe(false);
    expect(moneyAllowed(gate(person("child"), "child"))).toBe(false);
    expect(moneyAllowed(gate(person("guest")))).toBe(false);
    for (const extra of [{ spoken: true }, { bare: true }, { surface: "robot" }]) expect(moneyAllowed(gate(adult, "adult", extra))).toBe(false);
    expect(allowedHouseholdIds(gate(adult))).toContain("money");
    expect(HOUSEHOLD_TOOLS.at(-1)!.id).toBe("money");
  });

  test("a full turn drops money and keeps everything it had without it", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    // `scene` is a newer conditional tool that gives way early: adding money must not be what pushes it out.
    const gates = [true, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, false] as const;
    const offer = (cap: number, ids: string[]) => withTurnToolGates({ ...base, max_tools: cap }, ...gates, ids).tools_offered;
    const full = offer(base.max_tools!, []);
    expect(full).toContain("scene");
    expect(offer(full.length, ["money"])).toEqual(full);
    expect(offer(full.length + 1, ["money"]).filter((id) => id !== "money")).toEqual(full);
    expect(offer(full.length + 1, ["money"])).toContain("money");
  });

  test("reading is read only; logging and setting are side effecting", () => {
    expect(householdActionKind("money", "budgets")).toBe("read_only");
    expect(householdActionKind("money", "expenses")).toBe("read_only");
    expect(householdActionKind("money", "log")).toBe("side_effecting");
    expect(householdActionKind("money", "set_budget")).toBe("side_effecting");
  });
});

describe("log", () => {
  test("nothing is written before the person says yes, and it is written once", async () => {
    on();
    const adult = person();
    const args = { action: "log", amount: 12.5, category: "Groceries", note: "milk" };
    const first = await run(adult, args);
    expect(first.parked?.prompt).toContain("$12.50");
    expect(first.parked?.prompt).toContain("Groceries");
    expect(listExpenses(adult.id)).toEqual([]);
    const yes = await run(adult, args, { callId: "resumed:c1" });
    expect(yes.outcome.status).toBe("succeeded");
    expect(listExpenses(adult.id).map((row) => [row.amountCents, row.category, row.note])).toEqual([[1250, "Groceries", "milk"]]);
    const again = await run(adult, args, { callId: "resumed:c1" });
    expect(again.outcome.status).toBe("rejected");
    expect(listExpenses(adult.id).length).toBe(1);
  });

  test("a made-up resume with no card writes nothing", async () => {
    on();
    const adult = person();
    const forged = await run(adult, { action: "log", amount: 5, category: "Fun" }, { callId: "resumed:x" });
    expect(forged.outcome.status).toBe("rejected");
    expect(listExpenses(adult.id)).toEqual([]);
  });
});

describe("budgets", () => {
  test("a budget is set after a yes and read back with what is spent; another person sees none of it", async () => {
    on();
    const adult = person();
    const budget = { action: "set_budget", category: "Groceries", amount: 400 };
    expect((await run(adult, budget)).parked?.prompt).toContain("$400.00");
    await run(adult, budget, { callId: "resumed:c1" });
    const log = { action: "log", amount: 30, category: "groceries" };
    await run(adult, log);
    await run(adult, log, { callId: "resumed:c1" });
    expect(said(await run(adult, { action: "budgets" }))).toBe("Groceries: $30.00 of $400.00 spent this month, $370.00 left.");
    expect(said(await run(person(), { action: "budgets" }))).toBe("No budgets or spending yet this month.");
  });

  test("a teen is refused even if the model calls the tool", async () => {
    on();
    const result = await run(person("teen"), { action: "budgets" }, { band: "teen" });
    expect(result.outcome.status).toBe("rejected");
  });
});
