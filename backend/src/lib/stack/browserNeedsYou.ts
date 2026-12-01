import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { isOwnerOrAdmin } from "@/lib/access";
import { trigger } from "@/lib/notifications";
import { getStackClient } from "@/lib/stackEngine";
import { browserSessionPerson, forgetBrowserSessionPerson } from "./browserEvents";

export const BROWSER_SCREEN_ID = "browser";

export async function applyBrowserNeedsPerson(data: { session: string; host: string; reason: string; key_name: string | null; needed: boolean }): Promise<void> {
  const repeatKey = `browser.needs_you:${data.session}`;
  if (data.needed) {
    const personId = data.key_name === null ? browserSessionPerson(data.session) : undefined;
    const audience = personId
      ? [personId]
      : db.select().from(people).all().filter(isOwnerOrAdmin).map((person) => person.id);
    for (const recipientId of audience) await trigger("browser.needs_you", { site: data.host, reason: data.reason }, { repeatKey, recipientId });
    return;
  }
  const rows = db.select({ id: notificationDeliveries.id }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.typeId, "browser.needs_you"), eq(notificationDeliveries.repeatKey, repeatKey), isNull(notificationDeliveries.dismissedAt))).all();
  const stamp = new Date().toISOString();
  for (const row of rows) db.update(notificationDeliveries).set({ dismissedAt: stamp }).where(eq(notificationDeliveries.id, row.id)).run();
  forgetBrowserSessionPerson(data.session);
}

export function startBrowserNeedsYouSync(): () => void {
  let stopped = false;
  const controller = new AbortController();
  const listen = async () => {
    let pause = 5_000;
    while (!stopped) {
      try {
        const client = getStackClient();
        if (client.browserEvents) {
          await client.browserEvents((event) => { void applyBrowserNeedsPerson(event.data).catch(() => undefined); }, { signal: controller.signal });
          pause = 5_000;
        }
      } catch { pause = Math.min(pause * 2, 120_000); }
      if (!stopped) await new Promise<void>((resolve) => { const timer = setTimeout(resolve, pause); (timer as { unref?: () => void }).unref?.(); });
    }
  };
  void listen();
  return () => { stopped = true; controller.abort(); };
}
