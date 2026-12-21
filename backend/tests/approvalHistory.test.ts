import { expect, test } from "bun:test";
import { approvalHistory } from "@/lib/approvalHistory";

const row = (tool: string, decision: string) => ({ tool, decision });

test("the history for one tool, oldest first, from answered cards only", () => {
  const rows = [row("lights", "answered_yes"), row("mail", "answered_no"), row("lights", "asked"), row("lights", "answered_no"), row("lights", "edited_yes")];
  expect(approvalHistory(rows, "lights")).toEqual([{ accepted: true, edited: false }, { accepted: false, edited: false }, { accepted: true, edited: true }]);
  expect(approvalHistory(rows, "none")).toEqual([]);
});
