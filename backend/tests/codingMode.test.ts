import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { codingModeReadiness } from "@/lib/codingMode";
import { setHouseholdSettingValue } from "@/lib/settings";
import { CODING_STACK_MAP } from "@/lib/stackCodingSync";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770"); });
afterEach(() => __resetStackEngineForTests());

const roles = (state: string) => ({ roles: async () => ({ roles: [{ id: "chat", state: { state } }] }) }) as never;
const ids: string[] = ["coding_enabled", "engine", "pieces", "hardware", "memory", "self_test", "client", "bench"];

describe("coding mode readiness (QWEN4-ONLY-01: coding rides the chat model, there is no mode switch)", () => {
  test("with the chat model installed, every engine item is done and the items keep their order", async () => {
    setHouseholdSettingValue("coding.enabled", true);
    __setStackClientForTests(roles("ready"));
    const value = await codingModeReadiness();
    expect(value.items.map((item) => item.id as string)).toEqual(ids);
    const states = Object.fromEntries(value.items.map((item) => [item.id, item.state]));
    for (const id of ["coding_enabled", "engine", "pieces", "hardware", "memory", "self_test", "bench"]) expect(states[id]).toBe("done");
  });

  test("with the chat model not installed, the engine items are not done and coding is not ready", async () => {
    setHouseholdSettingValue("coding.enabled", true);
    __setStackClientForTests(roles("notInstalled"));
    const value = await codingModeReadiness();
    const states = Object.fromEntries(value.items.map((item) => [item.id, item.state]));
    expect(states.engine).toBe("manual"); expect(states.pieces).toBe("can_do"); expect(states.bench).toBe("manual");
    expect(value.ready).toBe(false);
  });

  test("coding turned off keeps the first item open", async () => {
    setHouseholdSettingValue("coding.enabled", false);
    __setStackClientForTests(roles("ready"));
    const value = await codingModeReadiness();
    expect(value.first_unmet).toBe("coding_enabled");
  });

  test("a Stack outage fails closed, and no setting is pushed as a coding mode", async () => {
    __setStackClientForTests({ roles: async () => { throw new Error("offline"); } } as never);
    const value = await codingModeReadiness();
    expect(value.ready).toBe(false);
    expect(value.items.filter((item) => ["engine", "pieces", "hardware", "memory", "self_test", "bench"].includes(item.id)).every((item) => item.state === "manual")).toBe(true);
    expect(CODING_STACK_MAP.some((entry) => entry.home === "coding.home_mode")).toBe(false);
  });
});
