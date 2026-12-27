import { expect, test } from "bun:test";
import { receiptEffects } from "./effectClaim";
import { MAIL_LISTS_TOOL_ID } from "@/lib/accounts/mailListsTool";

test("mailing list unsubscribe has no sent receipt when no request was sent", () => {
  const outcome = {
    packageId: MAIL_LISTS_TOOL_ID,
    status: "succeeded",
    args: { action: "unsubscribe" },
    result: { data: { count: 0 } },
  } as never;
  expect(receiptEffects([outcome]).has("sent")).toBe(false);
});
