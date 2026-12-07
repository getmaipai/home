// MAIL-ANALYZE-05: the background mailbox sweep and standing local rules are callable on demand, and the scheduler
// hook stays disabled by default until the architect verdict and safety note allow background runs.
import { describe, expect, test } from "bun:test";
import { MAIL_BACKGROUND_ENABLED, runScheduledMailSweep } from "./mailAnalyzeTool";

describe("mail background gate", () => {
  test("the flag is off and a scheduled sweep does nothing and never reads the mailbox", async () => {
    expect(MAIL_BACKGROUND_ENABLED).toBe(false);
    let reads = 0;
    const out = await runScheduledMailSweep({ page: async () => { reads++; return { records: [], next: null }; }, readBody: async () => { reads++; return ""; } });
    expect(out).toEqual({ status: "disabled" });
    expect(reads).toBe(0);
  });
});
