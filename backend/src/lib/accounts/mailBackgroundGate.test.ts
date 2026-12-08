// MAIL-ANALYZE-05: the background mailbox sweep and standing local rules are callable on demand, and the scheduler
// hook stays disabled by default until the architect verdict and safety note allow background runs.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MAIL_BACKGROUND_ENABLED, runScheduledMailSweep } from "./mailAnalyzeTool";

describe("mail background gate", () => {
  test("the flag is off and a scheduled sweep does nothing and never reads the mailbox", async () => {
    expect(MAIL_BACKGROUND_ENABLED).toBe(false);
    let reads = 0;
    const out = await runScheduledMailSweep({ page: async () => { reads++; return { records: [], next: null }; }, readBody: async () => { reads++; return ""; } });
    expect(out).toEqual({ status: "disabled" });
    expect(reads).toBe(0);
  });

  test("the flag's comment cites the integrations design note (4.4), not a RULES.md rule", () => {
    const source = readFileSync(new URL("./mailAnalyzeTool.ts", import.meta.url), "utf8");
    const at = source.indexOf("export const MAIL_BACKGROUND_ENABLED");
    const comment = source.slice(Math.max(0, at - 400), at);
    expect(comment).not.toContain("RULES");
    expect(comment).toContain("4.4");
  });
});
