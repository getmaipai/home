import { expect, test } from "bun:test";
import { statusAppsPollMs } from "@/shell/useStatusApps";
import { SHELL_CODE_SESSIONS_POLL_MS } from "@/shell/useShellCodeAttention";
import { computerSummaryPollMs } from "@/shell/ActivityBell";

test("background reads are paced to what they show (UI-SPEED-04)", () => {
  expect(statusAppsPollMs([{ state: "operational" }])).toBe(30_000);
  expect(statusAppsPollMs([{ state: "operational" }, { state: "down" }])).toBe(10_000);
  expect(statusAppsPollMs(undefined)).toBe(30_000);
  expect(SHELL_CODE_SESSIONS_POLL_MS).toBe(30_000);
  expect(computerSummaryPollMs(true)).toBe(5_000);
  expect(computerSummaryPollMs(false)).toBe(30_000);
});
