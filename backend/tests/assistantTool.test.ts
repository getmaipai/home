import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { assistantVerdict, runAssistantTool, ASSISTANT_TOOL_ID } from "@/lib/assistant/tool";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { catalogEntries } from "@/lib/modelCatalog";
import { listErrands, createErrand } from "@/lib/errands/errand";
import { runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { listTurnSchedules } from "@/lib/schedules/turnSchedules";
import { getHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

describe("CHAT-ASSIST-01", () => {
  type Person = typeof people.$inferSelect;
  let sage: Person;
  let n = 0;
  const make = (role: "adult" | "child" | "owner"): Person => {
    const row = { ...sage, id: `person-assist${++n}`, displayName: `Nova ${n}`, role };
    db.insert(people).values(row).run();
    return row;
  };
  const owner = (): Person => sage;
  const child = (): Person => make("child");
  beforeEach(async () => {
    resetDb();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  });
  const run = (actor: ReturnType<typeof owner>, args: Record<string, unknown>) => runAssistantTool({ actor, args, callId: "c1" });
  const verdict = (actor: ReturnType<typeof owner>, args: Record<string, unknown>, extra: { tainted?: boolean; sources?: string[] } = {}) =>
    assistantVerdict({ actor, args, tainted: extra.tainted ?? false, adult: true, sources: extra.sources ?? [] });

  test("an errand starts from the tool and shows in status", async () => {
    const me = owner();
    expect((await run(me, { action: "errand_start", goal: "Find a quiet robot vacuum under 300" })).status).toBe("succeeded");
    expect(listErrands(me.id)).toHaveLength(1);
    expect(listErrands(me.id)[0]?.step).toBe("plan");
    expect((await run(me, { action: "status" })).result?.reply?.text).toContain("robot vacuum");
  });

  test("a spoken turn from the voice screen is offered the assistant tool, starts a task, and the tool says the result arrives in Activity", async () => {
    const me = owner();
    const { setHouseholdSettingValue } = await import("@/lib/settings");
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
    const { useDefaultScriptedStack } = await import("./stackFixture");
    const { withStub } = await import("./turnMachine/toolHarness");
    const { runTurnNext } = await import("@/lib/turnMachine/turnNext");
    useDefaultScriptedStack();
    const call = [{ id: "voice-task", name: ASSISTANT_TOOL_ID, args: JSON.stringify({ action: "errand_start", goal: "Research how to reduce attic heat" }) }];
    let offered: string[] = [];
    const toolTexts: string[] = [];
    await withStub({ calls: (q) => { offered = (q.tools ?? []).map((t) => t.function.name); for (const m of q.messages ?? []) if (m.role === "tool") toolTexts.push(String(m.content)); return offered.includes(ASSISTANT_TOOL_ID) && toolTexts.length === 0 ? call : undefined; }, reply: () => "Started." }, () => runTurnNext(me, "chat", "research how to reduce attic heat for me", { spoken: true }));
    delete process.env.MAIPAI_LLAMA_SERVER_URL;
    const { __resetLlmSupervisorForTests } = await import("@/lib/llmSupervisor");
    __resetLlmSupervisorForTests();
    useDefaultScriptedStack();
    expect({ offered: offered.includes(ASSISTANT_TOOL_ID), started: listErrands(me.id).length }).toEqual({ offered: true, started: 1 });
    expect((await run(me, { action: "errand_start", goal: "Find a quiet robot vacuum" })).result?.reply?.text ?? "").toContain("Activity");
  });

  test("a real chat turn starts a free-form errand and its read-only steps finish with a written answer", async () => {
    const me = owner();
    const { setHouseholdSettingValue } = await import("@/lib/settings");
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
    const { useDefaultScriptedStack } = await import("./stackFixture");
    const { withStub } = await import("./turnMachine/toolHarness");
    const { runTurnNext } = await import("@/lib/turnMachine/turnNext");
    useDefaultScriptedStack();
    const call = [{ id: "errand-start", name: ASSISTANT_TOOL_ID, args: JSON.stringify({ action: "errand_start", goal: "Research how to reduce attic heat" }) }];
    let offered: string[] = [];
    const turn = await withStub({ calls: (q) => { offered = (q.tools ?? []).map((t) => t.function.name); return offered.includes(ASSISTANT_TOOL_ID) ? call : undefined; }, reply: () => "Started." }, () => runTurnNext(me, "chat", "start an errand to research how to reduce attic heat"));
    delete process.env.MAIPAI_LLAMA_SERVER_URL;
    const { __resetLlmSupervisorForTests } = await import("@/lib/llmSupervisor");
    __resetLlmSupervisorForTests();
    useDefaultScriptedStack();
    expect(turn.ok).toBe(true);
    expect({ offered: offered.includes(ASSISTANT_TOOL_ID), step: listErrands(me.id)[0]?.step }).toEqual({ offered: true, step: "plan" });
    const deps: ErrandDeps = {
      allowed: async () => true,
      search: async () => [{ title: "Energy guide", url: "https://example.com/attic", text: "Seal air leaks before adding insulation." }],
      compare: async () => [],
      plan: async () => "Find attic heat guidance",
      runPlanStep: async () => ({ result: "The guide recommends sealing air leaks before adding insulation." }),
    };
    await runDueErrands(deps);
    await runDueErrands(deps);
    await runDueErrands(deps);
    const done = listErrands(me.id)[0]!;
    expect(done.status).toBe("done");
    expect(done.planState?.result).toContain("sealing air leaks");
    expect(done.result).toBeTruthy();
  });

  test("stopping asks on a card that names the errand; a stranger's id is refused", async () => {
    const me = owner();
    await run(me, { action: "errand_start", goal: "Find a quiet robot vacuum" });
    const id = listErrands(me.id)[0]!.id;
    const ask = verdict(me, { action: "errand_stop", id });
    expect(ask).toMatchObject({ allow: false, reason: "confirm_needed" });
    expect(JSON.stringify(ask)).toContain("robot vacuum");
    expect(verdict(make("adult"), { action: "errand_stop", id })).toMatchObject({ reason: "not_available" });
  });

  test("a scheduled task is created for the person", async () => {
    const me = owner();
    expect((await run(me, { action: "task_add", text: "Tell me the weather", time: "07:00", days: [1] })).status).toBe("succeeded");
    expect(listTurnSchedules(me.id)).toHaveLength(1);
  });

  test("a child is refused every action, in the gate and in the shared functions", async () => {
    const kid = child();
    expect(assistantVerdict({ actor: kid, args: { action: "status" }, tainted: false, adult: false, sources: [] }).allow).toBe(false);
    expect(await createErrand(kid.id, "Find a quiet robot vacuum")).toBe("refused");
  });

  test("a tainted turn reads but never writes; a watch needs an address the person wrote", () => {
    const me = owner();
    expect(verdict(me, { action: "status" }, { tainted: true }).allow).toBe(true);
    expect(verdict(me, { action: "errand_start", goal: "x" }, { tainted: true }).allow).toBe(false);
    const add = { action: "watch_add", url: "https://example.com/item", below: 10 };
    expect(verdict(me, add).allow).toBe(false);
    expect(verdict(me, add, { sources: ["watch https://example.com/item for me"] }).allow).toBe(true);
  });

  test("a rule change always asks, names old and new, and only an admin may change a household one", async () => {
    const me = owner();
    const ask = verdict(me, { action: "rule_set", rule: "reminders", value: "ask" });
    expect(JSON.stringify(ask)).toContain('from \\"do\\" to \\"ask\\" for everyone');
    const adult = make("adult");
    expect(verdict(adult, { action: "rule_set", rule: "reminders", value: "ask" }).allow).toBe(false);
    expect((await run(me, { action: "rule_set", rule: "reminders", value: "ask" })).status).toBe("succeeded");
    expect(getHouseholdSettingValue("tools.remind.mode")).toBe("ask");
  });

  test("the unprompted dial uses the confirmed per-person settings-by-chat path", async () => {
    const me = owner();
    const args = { action: "rule_set", rule: "unprompted_messages", value: "quiet" };
    expect(verdict(me, args)).toMatchObject({ allow: false, reason: "confirm_needed" });
    // The policy runner allows this exact call after confirmation; the caller then runs the tool.
    const { policyNode } = await import("@/lib/turnMachine/nodes/policy");
    const policy = await policyNode({ actor: me, context: [], crisis: false, temporary: false, background: false, assistantAllowed: true, surface: "chat", speakerEvidence: { kind: "identified" } } as never, {
      calls: [{ tool: ASSISTANT_TOOL_ID, args, id: "c1" }], preConfirmed: { kind: "side_effecting", request: { tool: ASSISTANT_TOOL_ID, args, callId: "c1" } },
    } as never, new AbortController().signal);
    expect(policy.output.entries[0]?.decision.allow).toBe(true);
    const result = await run(me, args);
    expect(result.status).toBe("succeeded");
    expect((await import("@/lib/settings")).getPersonSettingValue(me, "unprompted.dial")).toBe("quiet");
  });

  test("offered only when the gate says so, and keeps its place when the set is full", () => {
    const budget = resolveTurnBudget(catalogEntries().find((m) => m.role === "chat" && m.turn_budget?.max_tools === 16)!.id, "adult");
    const off = (n: number) => Array<boolean>(n).fill(false);
    const offered = (ok: boolean) => (withTurnToolGates as (...args: unknown[]) => ReturnType<typeof withTurnToolGates>)(budget, ...off(8), null, ...off(17), [], false, false, ok).tools_offered;
    expect(offered(false)).not.toContain(ASSISTANT_TOOL_ID);
    if (budget.rounds > 0) expect(offered(true)).toContain(ASSISTANT_TOOL_ID);
  });

  test("a full media turn keeps the assistant tool and drops a rarely used one instead", () => {
    const budget = resolveTurnBudget(catalogEntries().find((m) => m.role === "chat" && m.turn_budget?.max_tools === 16)!.id, "adult");
    // Pictures, videos, music, voiceover, film, browser: the full set a hub with every media engine offers.
    const args = Array<unknown>(30).fill(false);
    for (const on of [0, 1, 2, 3, 11, 12, 24, 29]) args[on] = true;
    args[8] = null;
    args[26] = [];
    const offered = (withTurnToolGates as (...a: unknown[]) => ReturnType<typeof withTurnToolGates>)(budget, ...args).tools_offered;
    expect(offered).toContain(ASSISTANT_TOOL_ID);
    expect(offered.length).toBeLessThanOrEqual(16);
    for (const base of ["remember", "remind", "timer", "weather", "websearch"]) expect(offered).toContain(base);
  });
});
