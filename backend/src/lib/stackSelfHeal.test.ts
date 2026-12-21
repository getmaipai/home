import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listIssues } from "@/lib/issues";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { setHouseholdSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { __setStackPortProbeForTests, __resetStackSelfHealForTests, __setNotifierForTests, __setStackLaunchdRunnerForTests, __setStackHealPlatformForTests, engineCrashSummary, healNoticeText, pollStackSelfHeal, UNREACHABLE_GAVE_UP_MS, UNREACHABLE_NOTICE_MS, SERVICE_KICKSTART_INTERVAL_MS } from "@/lib/stackSelfHeal";
import { installRoot } from "@/lib/localStackService";

const sent: Array<{ type: string; text: string }> = [];
let up = true;
let events: Array<Record<string, unknown>> = [];
const now = Date.parse("2026-10-17T14:50:00.000Z");
beforeEach(() => {
  sent.length = 0; up = true; events = [];
  __resetStackSelfHealForTests();
  setHouseholdSettingValue("engines.stack.where", "this_computer");
  __setNotifierForTests(async (type, vars) => { sent.push({ type, text: vars.text ?? "" }); });
  __setStackClientForTests({
    health: async () => { if (!up) throw new StackError("unreachable", "down"); return { health: [] }; },
    selfHeal: async () => ({ enabled: true, crashesByDay: [{ day: "2026-10-17", crashes: 2, healed: 1, gaveUp: 1 }], events, stopped: [], healing: [] }),
  } as never);
});
afterEach(() => { __setStackPortProbeForTests(null); __setStackLaunchdRunnerForTests(null); __setStackHealPlatformForTests(null); __setNotifierForTests(null); __resetStackEngineForTests(); __resetStackSelfHealForTests(); });

const healed = (id: string, role = "chat") => ({ id, kind: "healed", at: "2026-10-17T14:48:12.000Z", role, cause: "x", causeKind: "killed", seconds: 12, crashedAt: "2026-10-17T14:48:00.000Z" });

test("a restart the Stack did becomes one admin notification, once per incident", () => {
  expect(healNoticeText(healed("a") as never)).toMatch(/^Chat engine crashed and was restarted at \d\d:\d\d; it was back in 12 seconds\.$/);
});

test("the same incident is not announced twice, and a flapping engine is one notice per 10 minutes", async () => {
  events = [healed("chat:1:healed"), { ...healed("chat:2:healed"), crashedAt: "2026-10-17T14:49:00.000Z" }, healed("embed:1:healed", "embed")];
  await pollStackSelfHeal(now);
  await pollStackSelfHeal(now + 30_000);
  expect(sent.filter((n) => n.type === "stack.engine_healed")).toHaveLength(2);
});

test("old news is not replayed", async () => {
  events = [{ ...healed("old"), at: "2026-10-16T01:00:00.000Z" }];
  await pollStackSelfHeal(now);
  expect(sent).toHaveLength(0);
});

test("local macOS Stack down: asks launchd after a minute at most every two minutes; Repairs explains what to do", async () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  setHouseholdSettingValue("engines.stack.where", "this_computer");
  mkdirSync(join(installRoot(), "stack"), { recursive: true });
  writeFileSync(join(installRoot(), "stack", ".user"), "sage\n");
  __setStackHealPlatformForTests("darwin");
  const kicks: string[] = [];
  __setStackLaunchdRunnerForTests((user, label) => { kicks.push(user); expect(user).toBe("sage"); expect(label).toBe("com.maipai.stack"); return { status: 0 }; });
  up = false;
  await pollStackSelfHeal(now);
  await pollStackSelfHeal(now + 60_000);
  expect(kicks).toHaveLength(1);
  await pollStackSelfHeal(now + 90_000);
  expect(kicks).toHaveLength(1);
  await pollStackSelfHeal(now + 60_000 + SERVICE_KICKSTART_INTERVAL_MS);
  expect(kicks).toHaveLength(2);
  await pollStackSelfHeal(now + UNREACHABLE_NOTICE_MS + 61_000);
  await pollStackSelfHeal(now + UNREACHABLE_NOTICE_MS + 90_000);
  expect(sent[0]?.text).toContain("Home cannot reach the AI");
  expect(listIssues().find((i) => i.key === "unreachable")).toMatchObject({ severity: "warning", title: "Home asked the computer to start the AI service" });
  await pollStackSelfHeal(now + UNREACHABLE_GAVE_UP_MS);
  expect(listIssues().find((i) => i.key === "unreachable")).toMatchObject({ severity: "error", title: "The AI service did not start: open Repairs" });
  up = true;
  await pollStackSelfHeal(now + UNREACHABLE_GAVE_UP_MS + 30_000);
  expect(listIssues().find((i) => i.key === "unreachable")).toBeUndefined();
});

test("remote Stack does not ask local launchd to start anything", async () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  setHouseholdSettingValue("engines.stack.where", "another_computer");
  __setStackHealPlatformForTests("darwin");
  const runner = () => { throw new Error("must not run"); };
  __setStackLaunchdRunnerForTests(runner);
  up = false;
  await pollStackSelfHeal(now);
  await pollStackSelfHeal(now + 60_000);
});

test("the Status page line counts today's crashes", async () => {
  await pollStackSelfHeal(now);
  expect(engineCrashSummary(new Date(now))).toMatchObject({ count: 2, healed: 1, gave_up: 1, line: "Engines crashed 2 times today; the Stack restarted 1 of them and gave up on 1." });
  expect(engineCrashSummary(new Date("2026-10-18T10:00:00Z")).line).toBe("No engine has crashed today.");
});

test("a Stack that moved to another local port is found and Home is repointed, once, after a minute", async () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  __setStackPortProbeForTests(async (port) => port === 8771);
  up = false;
  await pollStackSelfHeal(now);
  await pollStackSelfHeal(now + 30_000);
  expect(getHouseholdSettingValue("engines.stack.url")).toBe("http://127.0.0.1:8770");
  await pollStackSelfHeal(now + 60_000);
  expect(getHouseholdSettingValue("engines.stack.url")).toBe("http://127.0.0.1:8771");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("http://127.0.0.1:8771");
});

test("two Stacks answering, or none, leaves the address alone and Repairs names the address tried", async () => {
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  __setStackPortProbeForTests(async (port) => port === 8771 || port === 8772);
  up = false;
  await pollStackSelfHeal(now);
  await pollStackSelfHeal(now + UNREACHABLE_NOTICE_MS);
  expect(getHouseholdSettingValue("engines.stack.url")).toBe("http://127.0.0.1:8770");
  expect(listIssues().find((i) => i.key === "unreachable")?.detail).toContain("http://127.0.0.1:8770");
});
