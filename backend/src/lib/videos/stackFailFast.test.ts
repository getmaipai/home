import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __setRoleHealthForTests, __resetMakingHealthForTests } from "@/lib/roleHealth";
import { __setVideoStatusReaderForTests } from "./ready";
import { runGenerateVideo, VIDEO_STACK_UNREACHABLE_LINE } from "./tool";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8771");
  __setStackClientForTests({ roles: async () => { throw new Error("unreachable"); } } as never);
  __setRoleHealthForTests({ video: { availability: "starting", reason: "stack_unreachable", cause: "restarting" } });
  __setVideoStatusReaderForTests(async () => null);
});

afterEach(() => {
  __setVideoStatusReaderForTests(null);
  __setRoleHealthForTests({});
  __resetMakingHealthForTests();
  __setStackClientForTests(null);
});

describe("video Stack fail-fast", () => {
  test("generic video tool returns the one plain line immediately", async () => {
    const actor = createBenchPeople().owner;
    const start = performance.now();
    const result = await runGenerateVideo({ state: { actor, temporary: false, conversationId: null, turnId: null, surface: "chat", planBasis: { surfaceClass: "written" }, plan: {} } as never, args: { prompt: "A small red boat on a lake" }, callId: "failfast", spoken: false });
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(result.status).toBe("failed");
    expect(result.result?.reply?.text).toBe(VIDEO_STACK_UNREACHABLE_LINE);
    expect(JSON.stringify(result)).not.toMatch(/127\.0\.0\.1|unreachable|stack trace/i);
  });
});
