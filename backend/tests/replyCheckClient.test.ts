import { beforeEach, expect, test } from "bun:test";
import { openReplyCheckClient } from "@/lib/accounts/sessions";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const account = (over: Record<string, unknown>) => ({ id: "acct-1", person_id: "p1", account: "sage@example.com", provider: "microsoft", auth: "password", verbs: ["mail_read"], granted_scopes: [], status: "active", ...over }) as never;

test("an account whose sender stamp Home cannot check is never opened", async () => {
  let built = 0;
  const createClient = () => { built += 1; return {} as never; };
  expect(await openReplyCheckClient({ id: "p1" }, account({}), { createClient })).toBeNull();
  expect(await openReplyCheckClient({ id: "p1" }, account({ provider: "google", granted_scopes: ["https://www.googleapis.com/auth/gmail.readonly"] }), { createClient })).toBeNull();
  expect(await openReplyCheckClient({ id: "p1" }, account({ provider: "fastmail" }), { createClient })).toBeNull();
  expect(built).toBe(0);
});
