// MONEY-01: the money tool: local budgets and expenses, a card before anything is written, adults by default, and the first to give way on a full turn.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { moneyBudgets, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import { addExpense, listExpenses, spentThisMonth } from "@/lib/money/store";
import { resetDb } from "../../../tests/reset-db";
import { resolveTurnBudget, withTurnToolGates } from "../turnMachine/budget";
import { moneyTool, moneyAllowed, moneyToolSpec, runMoneyTool } from "./money";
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
    for (const extra of [{ spoken: true }, { bare: true }, { temporary: true }, { surface: "robot" }]) expect(moneyAllowed(gate(adult, "adult", extra))).toBe(false);
    expect(allowedHouseholdIds(gate(adult))).toContain("money");
    expect(HOUSEHOLD_TOOLS.at(-1)!.id).toBe("money");
  });

  test("money never takes a place: assistant, write_prompt and everything else keep theirs at every cap", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    const gates = [true, true, true, true, false, false, false, false, null, true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, false] as const;
    const offer = (cap: number, ids: string[]) => withTurnToolGates({ ...base, max_tools: cap }, ...gates, ids, false, false, true).tools_offered;
    let room = 0;
    for (let cap = 10; cap <= 24; cap++) {
      let without: string[];
      try { without = offer(cap, []); } catch { continue; }
      const withMoney = offer(cap, ["money"]);
      expect(withMoney.filter((id) => id !== "money")).toEqual(without);
      expect(withMoney.includes("money")).toBe(without.length < cap);
      if (withMoney.includes("money")) room++;
    }
    expect(room).toBeGreaterThan(0);
    expect(offer(16, [])).toContain("assistant");
  });

  test("the toolset is read and log only", () => {
    expect(moneyTool.actions).toEqual(["budgets", "expenses", "log"]);
  });

  test("reading is read only; logging and setting are side effecting", () => {
    expect(householdActionKind("money", "budgets")).toBe("read_only");
    expect(householdActionKind("money", "expenses")).toBe("read_only");
    expect(householdActionKind("money", "log")).toBe("side_effecting");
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
  test("a budget is read back with what is spent; another person sees none of it", async () => {
    on();
    const adult = person();
    const at = new Date().toISOString();
    db.insert(moneyBudgets).values({ id: "budget-abc123", personId: adult.id, category: "Groceries", monthlyCents: 40000, currency: "USD", createdAt: at, updatedAt: at, provenance: "test", hlc: nextHlc() }).run();
    const log = { action: "log", amount: 30, category: "groceries" };
    await run(adult, log);
    await run(adult, log, { callId: "resumed:c1" });
    expect(said(await run(adult, { action: "budgets" }))).toBe("Groceries: $30.00 of $400.00 spent this month, $370.00 left.");
    expect(said(await run(person(), { action: "budgets" }))).toBe("No budgets or spending yet this month.");
  });

  test("there is no way to set a budget from chat", async () => {
    on();
    const result = await run(person(), { action: "set_budget", category: "Groceries", amount: 400 });
    expect(result.outcome.status).toBe("rejected");
    expect(result.parked).toBeUndefined();
  });

  test("a teen is refused even if the model calls the tool", async () => {
    on();
    const result = await run(person("teen"), { action: "budgets" }, { band: "teen" });
    expect(result.outcome.status).toBe("rejected");
  });
});

describe("dates", () => {
  test("a day that does not exist or has not happened yet writes nothing and shows no card", async () => {
    on();
    const adult = person();
    for (const date of ["2026-02-30", "2026-13-01", "2999-01-01"]) {
      const result = await run(adult, { action: "log", amount: 5, category: "Fun", date });
      expect([date, result.outcome.status, result.parked]).toEqual([date, "rejected", undefined]);
    }
    expect(listExpenses(adult.id)).toEqual([]);
  });

  test("this month's spending stops at the end of the month", async () => {
    on();
    const adult = person();
    addExpense(adult.id, { category: "Fun", amountCents: 100, spentOn: "2026-03-31" });
    addExpense(adult.id, { category: "Fun", amountCents: 700, spentOn: "2026-04-01" });
    addExpense(adult.id, { category: "Fun", amountCents: 900, spentOn: "2026-02-28" });
    expect(spentThisMonth(adult.id, "fun", "2026-03-15")).toBe(100);
    const read = await runMoneyTool({ actor: adult as never, band: "adult", args: { action: "budgets" }, callId: "c1", run: {}, context: [], approved: false }, new Date(2026, 2, 15));
    expect(said(read)).toBe("Fun: $1.00 spent this month, no budget set.");
  });
});

describe("which budget", () => {
  const budget = (personId: string, category: string) => {
    const at = new Date().toISOString();
    db.insert(moneyBudgets).values({ id: `budget-${category}`, personId, category, monthlyCents: 40000, currency: "USD", createdAt: at, updatedAt: at, provenance: "test", hlc: nextHlc() }).run();
  };

  test("the tool spec lists the person's own budget categories and nobody else's", () => {
    const adult = person();
    budget(adult.id, "Groceries");
    budget(person().id, "Secrets");
    const spec = JSON.stringify(moneyToolSpec({ actor: adult as never }));
    expect(spec).toContain("Groceries");
    expect(spec).not.toContain("Secrets");
    expect(moneyTool.spec({ actor: adult as never, band: "adult" }).description).toContain("Groceries");
  });

  test("the card says which budget it counts against, or that there is none", async () => {
    on();
    const adult = person();
    budget(adult.id, "Groceries");
    const hit = await run(adult, { action: "log", amount: 5, category: "groceries" });
    expect(hit.parked?.prompt).toContain("It counts against your Groceries budget.");
    const miss = await run(adult, { action: "log", amount: 5, category: "Food" }, { callId: "c2" });
    expect(miss.parked?.prompt).toContain("It counts against no budget.");
  });
});

describe("expenses over a range", () => {
  test("since and until bound the list, the total covers the whole period, and a cut list says so", async () => {
    on();
    const adult = person();
    for (let n = 1; n <= 25; n++) addExpense(adult.id, { category: "Fun", amountCents: 100, spentOn: `2026-03-${String(n).padStart(2, "0")}` });
    addExpense(adult.id, { category: "Fun", amountCents: 5000, spentOn: "2026-04-02" });
    const march = said(await run(adult, { action: "expenses", since: "2026-03-01", until: "2026-03-31" }));
    expect(march).toContain("Total $25.00 from 25 expenses, 2026-03-01 to 2026-03-31.");
    expect(march).toContain("Showing 20 of 25.");
    expect(march).not.toContain("$50.00");
    const two = said(await run(adult, { action: "expenses", since: "2026-03-24", until: "2026-03-25" }));
    expect(two).toContain("Total $2.00 from 2 expenses");
    expect(two).not.toContain("Showing");
  });

  test("a range that is not real days is refused", async () => {
    on();
    const adult = person();
    for (const range of [{ since: "2026-02-30" }, { since: "2026-03-02", until: "2026-03-01" }]) {
      expect((await run(adult, { action: "expenses", ...range })).outcome.status).toBe("rejected");
    }
  });
});
