import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { getNotificationType } from "@/lib/notificationTypes";
import { NOTIFICATION_COPY } from "@/lib/notificationCopy";
import { NOTIFICATION_ES } from "@/lib/notificationCopyEs";
import { renderNotification } from "@/lib/i18nServer";
import { deliverHeldNotifications, listPending, trigger } from "@/lib/notifications";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); });

// GATE-FIX-03: mock.restore() does not give the real clock back.
afterEach(() => { setSystemTime(); });

async function owner(): Promise<{ client: TestClient; row: PersonRow }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  return { client, row };
}

test("the declared type carries the same level and toast posture as coding.session_done", () => {
  const done = getNotificationType("coding.session_done")!;
  const reply = getNotificationType("mail.reply_arrived");
  expect(reply).toBeTruthy();
  expect(reply!.level).toBe(done.level);
  expect(reply!.toast).toBe(done.toast);
  expect(reply!.audience).toBe("person");
  expect(reply!.configurable).toBe(true);
  expect([...reply!.defaultChannels]).toEqual(["in_app"]);
  expect(reply!.template).toBe("A reply came in to a message you sent.");
});

test("a planted sender and subject stay out of both the English and the Spanish text", async () => {
  const { row } = await owner();
  const vars = { fromDisplayName: "Nova Reyes", subject: "the lease renewal" };
  await trigger("mail.reply_arrived", vars, { personId: row.id });

  const english = renderNotification("mail.reply_arrived", vars, "en-US");
  const spanish = renderNotification("mail.reply_arrived", vars, "es");
  expect(english).toBe("A reply came in to a message you sent.");
  expect(spanish).toBe(NOTIFICATION_ES["mail.reply_arrived"]!);
  for (const line of [english!, spanish!, listPending(row)[0]!.text]) {
    expect(line).not.toContain("Nova");
    expect(line).not.toContain("Reyes");
    expect(line).not.toContain("lease");
  }
  expect(NOTIFICATION_COPY["mail.reply_arrived"]!.message).toBe("A reply came in to a message you sent.");
});

test("quiet hours hold the notification and release it when the window ends", async () => {
  setSystemTime(new Date(2026, 9, 6, 2, 0));
  try {
    const { row } = await owner();
    setHouseholdSettingValue("household.quiet_hours.from", "21:00");
    setHouseholdSettingValue("household.quiet_hours.to", "07:00");
    await trigger("mail.reply_arrived", {}, { personId: row.id });
    expect(listPending(row)).toHaveLength(0);
    setSystemTime(new Date(2026, 9, 6, 7, 0));
    await deliverHeldNotifications();
    expect(listPending(row).map((item) => item.text)).toContain("A reply came in to a message you sent.");
  } finally { mock.restore(); }
});

test("the Telegram sender is never called for this type", async () => {
  const { client, row } = await owner();
  setHouseholdSettingValue("notifications.telegram.bot_token", "test-token");
  await client.request("/api/settings", { method: "PUT", body: { scope: `person:${row.id}`, key: "notifications.telegram.chat_id", value: "12345" } });
  const sent: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((_url: string, init?: RequestInit) => { sent.push(String(init?.body)); return Promise.resolve(new Response("{}", { status: 200 })); }) as unknown as typeof fetch;
  try {
    await trigger("mail.reply_arrived", {}, { personId: row.id });
    expect(sent).toEqual([]);
    expect(listPending(row)[0]!.channels).toEqual(["in_app"]);
  } finally { globalThis.fetch = originalFetch; }
});
