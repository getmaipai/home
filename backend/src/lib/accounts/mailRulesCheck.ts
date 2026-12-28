// MAIL-ANALYZE-06: approved local mail rules run when the mail copy syncs, so a scheduled job starts a sync for every account that has one.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mailLocalRules, people } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { openLocalRuleStore } from "./mailRulesStore";
import { openMailSessionFor } from "./sessions";
import { listAccounts } from "./store";

export async function checkMailRules(open: typeof openMailSessionFor = openMailSessionFor): Promise<void> {
  for (const row of db.select().from(mailLocalRules).where(eq(mailLocalRules.enabled, true)).all()) {
    const person = db.select().from(people).where(eq(people.id, row.personId)).get();
    if (!person || !isAdultRole(person.role)) continue;
    const account = listAccounts(person.id).find((item) => item.id === row.accountId && item.status === "active");
    if (!account || !account.verbs.includes("mail_read") || !account.verbs.includes("mail_send")) continue;
    if (!openLocalRuleStore(person.id, account.id).rules().some((rule) => rule.status !== "proposed")) continue;
    try {
      const session = await open(person, account, "mail_read");
      session.refreshIndex?.();
      await session.close();
    } catch {
      // One account that will not open must not stop the others; a refused sign-in is reported where it is detected.
    }
  }
}
