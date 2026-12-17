// "Mute this sender" on a reply alert: the address kept on the person's own alert row joins their muted list, and is dropped from the row.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { mutedSenderSet, mutedThreadSet } from "./replyAlerts";

export type MuteResult = { ok: true } | { ok: false; status: 404 | 400; error: string };

export function muteSenderFromAlert(person: PersonRow, notificationId: string): MuteResult {
  const gone: MuteResult = { ok: false, status: 404, error: "That alert is not there any more. Refresh the page and try again." };
  const row = db.select().from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.id, notificationId), eq(notificationDeliveries.recipientId, person.id), eq(notificationDeliveries.typeId, "mail.reply_arrived"))).get();
  if (!row) return gone;
  const values = row.values ? (JSON.parse(row.values) as Record<string, string>) : {};
  const sender = values.sender;
  if (!sender) return { ok: false, status: 400, error: "This alert does not say who sent the reply. Add the address under Muted senders in Settings instead." };
  const muted = mutedSenderSet(getPersonSettingValue(person, "mail.muted_senders"));
  const saved = setValue(person, `person:${person.id}`, "mail.muted_senders", [...new Set([...muted, sender.toLowerCase()])].join(", "));
  if (!saved.ok) return { ok: false, status: 400, error: "The sender could not be muted. Add the address under Muted senders in Settings instead." };
  delete values.sender;
  db.update(notificationDeliveries).set({ values: JSON.stringify(values) }).where(eq(notificationDeliveries.id, notificationId)).run();
  return { ok: true };
}

/** "Mute this conversation" on a reply alert. Keep at most the newest 200 unique thread ids. */
export function muteThreadFromAlert(person: PersonRow, notificationId: string): MuteResult {
  const gone: MuteResult = { ok: false, status: 404, error: "That alert is not there any more. Refresh the page and try again." };
  const row = db.select().from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.id, notificationId), eq(notificationDeliveries.recipientId, person.id), eq(notificationDeliveries.typeId, "mail.reply_arrived"))).get();
  if (!row) return gone;
  let values: Record<string, string>;
  try { values = row.values ? JSON.parse(row.values) as Record<string, string> : {}; } catch { values = {}; }
  const thread = values.thread;
  if (!thread) return { ok: false, status: 400, error: "This alert does not include a conversation id. Add it under Muted conversations in Settings instead." };
  const existing = [...mutedThreadSet(getPersonSettingValue(person, "mail.muted_threads"))];
  const next = [...new Set([...existing.filter((id) => id !== thread.toLowerCase()), thread.toLowerCase()])].slice(-200);
  const saved = setValue(person, `person:${person.id}`, "mail.muted_threads", next.join(" "));
  if (!saved.ok) return { ok: false, status: 400, error: "The conversation could not be muted. Add its id under Muted conversations in Settings instead." };
  delete values.thread;
  db.update(notificationDeliveries).set({ values: JSON.stringify(values) }).where(eq(notificationDeliveries.id, notificationId)).run();
  return { ok: true };
}
