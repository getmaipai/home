import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { replyAlertsAllowed } from "@/lib/accounts/proactiveWiring";
import { listValues, setValue } from "@/lib/settings";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z";
function person(id: string, role: "owner" | "teen" | "child" | "guest"): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}
const row = (id: string) => db.select().from(people).all().find((p) => p.id === id)!;
const listed = (id: string) => { const r = listValues(row(id), `person:${id}`); return r.ok && r.value.some((s) => s.key === "mail.reply_alerts"); };

beforeEach(() => {
  resetDb(); db.delete(people).run();
  person("person-owner0000001", "owner"); person("person-teen00000001", "teen"); person("person-child0000001", "child"); person("person-guest0000001", "guest");
});

test("adults have reply alerts; a teen or child has neither the alerts nor the switch until an admin allows it", () => {
  expect(replyAlertsAllowed(row("person-owner0000001"))).toBe(true);
  expect(listed("person-owner0000001")).toBe(true);
  for (const id of ["person-teen00000001", "person-child0000001"]) {
    expect(replyAlertsAllowed(row(id))).toBe(false);
    expect(listed(id)).toBe(false);
    // The person cannot allow themself.
    expect(setValue(row(id), `person:${id}`, "access.reply_alerts", true).ok).toBe(false);
    expect(setValue(row("person-owner0000001"), `person:${id}`, "access.reply_alerts", true).ok).toBe(true);
    expect(replyAlertsAllowed(row(id))).toBe(true);
    expect(listed(id)).toBe(true);
  }
  expect(replyAlertsAllowed(row("person-guest0000001"))).toBe(false);
});
