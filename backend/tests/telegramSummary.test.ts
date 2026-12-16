import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { deliverBrief, scrubNote } from "@/lib/accounts/briefQuiet";
import { trigger } from "@/lib/notifications";
import { getNotificationType } from "@/lib/notificationTypes";
import { setValue } from "@/lib/settings";
import { resetDb } from "./reset-db";

const AT = "2026-11-06T12:00:00.000Z";
function person(id: string, role: "owner" | "teen"): void {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
}
const row = (id: string) => db.select().from(people).all().find((p) => p.id === id)!;
const channels = () => db.select().from(notificationDeliveries).all().flatMap((d) => JSON.parse(d.channels) as string[]).sort();

beforeEach(() => { resetDb(); db.delete(people).run(); person("person-adult0000001", "owner"); person("person-teen00000001", "teen"); });

describe("the note may reach Telegram only for an adult who turned it on", () => {
  const send = async (id: string, on: boolean) => {
    const owner = row("person-adult0000001");
    setValue(row(id), `person:${id}`, "notifications.telegram.chat_id", "12345");
    if (on) setValue(owner, `person:${id}`, "notifications.brief.ready.telegram", true);
    await trigger("brief.ready", { text: "One thing today." }, { personId: id });
  };
  test("off by default", async () => { await send("person-adult0000001", false); expect(channels()).toEqual(["in_app"]); });
  test("on for an adult", async () => { await send("person-adult0000001", true); expect(channels()).toEqual(["in_app", "telegram"]); });
  test("never for a teen, whatever is stored", async () => { await send("person-teen00000001", true); expect(channels()).toEqual(["in_app"]); });
  test("a failed note stays in the app", () => { expect(getNotificationType("brief.failed")!.configurable).toBe(false); });
  test("links, addresses and numbers are removed before anything is sent", async () => {
    const dirty = "Nova wrote: open https://example.com/x?d=1 or evil.example.net/a, mail sage@example.com, call +1 (555) 010-2233. Meet at 10:30 on 2026-12-16.";
    const clean = scrubNote(dirty);
    expect(clean).not.toMatch(/example|555/);
    expect(clean).toContain("Meet at 10:30 on 2026-12-16.");
    let sent = "";
    await deliverBrief({ nothing_new: false, summary: dirty, items: [] }, [], "p", async (_t, vars) => { sent = vars.text!; });
    expect(sent).toBe(clean);
  });
});
