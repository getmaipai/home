import { expect, test } from "bun:test";
import { checkEffects, checkWriteClaims, receiptEffects } from "./effectClaim";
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

test("successful sender listing backs found_mail, including a partial index, while failure backs nothing", async () => {
  const judge = async () => JSON.stringify({ effects: ["found_mail"] });
  const raw = {
    callId: "mail-lists-call",
    packageId: MAIL_LISTS_TOOL_ID, status: "succeeded", args: { action: "senders" },
    result: { reply: { text: "A. sender@example.com. The mailing list is still being built and may be missing senders." } },
  };
  const partial = raw as never;
  expect(receiptEffects([partial], true).has("found_mail")).toBe(true);
  expect((await checkEffects("I found sender@example.com.", [partial], judge)).text).toContain("found sender@example.com");
  const failed = { ...raw, status: "failed" } as never;
  expect(receiptEffects([failed], true).has("found_mail")).toBe(false);
  expect(receiptEffects([partial], true).has("sent")).toBe(false);
});

test("a saved rule that lists matching mail backs found_mail, one with no matches does not", () => {
  const saved = (count: number) => ({ packageId: MAIL_LISTS_TOOL_ID, status: "succeeded", args: { action: "rule_add" }, result: { data: { count } } }) as never;
  expect(receiptEffects([saved(1)], true).has("found_mail")).toBe(true);
  expect(receiptEffects([saved(0)], true).has("found_mail")).toBe(false);
});

test("saying a saved mail rule was saved is not replaced by the memory line", async () => {
  const judge = async () => JSON.stringify({ effects: ["memory_saved"] });
  const saved = { packageId: MAIL_LISTS_TOOL_ID, status: "succeeded", args: { action: "rule_add" }, result: { data: { count: 1 } } } as never;
  expect((await checkWriteClaims("Done, I saved that rule.", [saved], judge)).text).toBe("Done, I saved that rule.");
  expect((await checkWriteClaims("Done, I saved that rule.", [], judge)).text).not.toBe("Done, I saved that rule.");
});
