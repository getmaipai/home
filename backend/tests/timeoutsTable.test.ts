import { describe, expect, test } from "bun:test";
import { TIMEOUTS } from "@/lib/timeouts";
import { FIRST_TOKEN_DEADLINE_MS, MINOR_ALWAYS_THINKING_DEADLINES_MS, STALL_DEADLINE_MS, resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { ADULT_WRITTEN_WEBSEARCH_DEADLINE_MS, SEARXNG_ATTEMPT_LIMIT_MS, SEARXNG_CONNECT_LIMIT_MS } from "@/lib/webSearchBudget";
import { STACK_REFUSAL_TTL_MS } from "@/lib/stackEngine";
import { ENGINE_START_STALL_TIMEOUT_MS } from "@/lib/sidecars";
import { LOCAL_PARSER_TIMEOUT_MS } from "@/lib/documentExtraction";
import { ROBOT_SELF_TEST_TIMEOUT_MS } from "@/lib/robotSelfTestRuns";

describe("OPS-12 timeouts table", () => {
  test("the table is frozen and every value is a positive number", () => {
    expect(Object.isFrozen(TIMEOUTS)).toBe(true);
    for (const value of Object.values(TIMEOUTS)) expect(value).toBeGreaterThan(0);
  });

  test("every value equals the literal it replaced", () => {
    expect(TIMEOUTS).toMatchObject({
      engineFirstTokenMs: 90000, engineStallMs: 20000, minorAlwaysThinkingModelMs: 60000, minorAlwaysThinkingTotalMs: 90000,
      fallbackBudgetModelMs: 20000, fallbackBudgetToolMs: 10000, fallbackBudgetTotalMs: 45000, stackRequestMs: 120000, stackOrdinaryRequestMs: 30000, stackCodingMs: 180000, stackJobMs: 150000, stackHealthProbeMs: 3000, browserRelayMs: 20000, stackRefusalTtlMs: 30000,
      searchConnectMs: 3000, searchAttemptMs: 5000, adultWrittenSearchToolMs: 15000, stackInstallStartGraceMs: 90000, stackInstallStartCommandMs: 20000,
      engineStartStallMs: 120000, modelDownloadIdleMs: 90000, documentParserMs: 15000, codingPullRequestMs: 20000, pushNotifyMs: 5000,
      faviconFetchMs: 10000, robotSelfTestMs: 15000,
    });
  });

  test("the moved sites still export the old values", () => {
    expect(FIRST_TOKEN_DEADLINE_MS).toBe(90000);
    expect(STALL_DEADLINE_MS).toBe(20000);
    expect(MINOR_ALWAYS_THINKING_DEADLINES_MS).toEqual({ model: 60000, total: 90000 });
    expect(resolveTurnBudgetBase("no-such-model-id").deadlines_ms).toMatchObject({ model: 20000, tool: 10000, total: 45000 });
    expect([SEARXNG_CONNECT_LIMIT_MS, SEARXNG_ATTEMPT_LIMIT_MS, ADULT_WRITTEN_WEBSEARCH_DEADLINE_MS]).toEqual([3000, 5000, 15000]);
    expect(STACK_REFUSAL_TTL_MS).toBe(30000);
    expect(ENGINE_START_STALL_TIMEOUT_MS).toBe(120000);
    expect(LOCAL_PARSER_TIMEOUT_MS).toBe(15000);
    expect(ROBOT_SELF_TEST_TIMEOUT_MS).toBe(15000);
  });
});
