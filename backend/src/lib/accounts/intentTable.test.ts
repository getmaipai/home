import { expect, test } from "bun:test";
import { getTableColumns } from "drizzle-orm";
import * as schema from "@/db/schema";
test("mail_send_intents table shape", () => {
  const t = (schema as Record<string, unknown>).mailSendIntents;
  expect(t).toBeDefined();
  expect(Object.keys(getTableColumns(t as never)).sort()).toEqual(["accountId","id","messageId","outcome","personId","settledAt","startedAt","toJson"]);
});
