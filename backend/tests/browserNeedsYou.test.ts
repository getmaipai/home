// HOME-BROWSER-05 (plan slice 12): the "needs you" alert for a held browser step says fixed words; a link carries ids only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { applyBrowserNeedsPerson } from "@/lib/stack/browserNeedsYou";
import { listPending } from "@/lib/notifications";
import { renderNotification } from "@/lib/i18nServer";
import { resetDb } from "./reset-db";

const stamp = "2026-12-01T12:00:00.000Z";
beforeEach(() => resetDb());
afterEach(() => resetDb());

test("a planted page title and address appear in neither the text nor the link", async () => {
  const owner = db.insert(people).values({ id: "needs-owner", displayName: "needs-owner", role: "owner", avatarSeed: "n", source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:browser" }).returning().get();
  await applyBrowserNeedsPerson({ session: "agent-sess1234", host: "secret-bank.example.com/login?token=abc", reason: "Pay Invoice 4411 for Aunt Marsha", key_name: "worker", needed: true });
  const row = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "browser.needs_you")).get()!;
  const view = listPending(owner)[0]!;
  const everything = JSON.stringify([row, view]);
  expect(row.subjectJobId).toBeNull();
  for (const planted of ["secret-bank", "token=abc", "Invoice", "Marsha"]) expect(everything).not.toContain(planted);
  expect(row.text).toContain("A browser step is waiting for you.");
  expect(view.action).toEqual({ kind: "open_screen", screen: "browser?session=agent-sess1234" });
  expect(renderNotification("browser.needs_you", {}, "es")).toBe("Un paso del navegador te está esperando.");
});
