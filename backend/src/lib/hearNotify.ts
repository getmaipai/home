import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { trigger } from "@/lib/notifications";
import type { HearEvent } from "@/lib/hear";
import { noticeOffer } from "@/lib/perception/noticeOffer";
import { noteMediaSound } from "@/lib/perception/mediaDialogue";

/** Rule A5: these classes may also wake a robot and send each owner one fixed notice, whatever tier they carry. */
const SAFETY_CLASSES: ReadonlySet<string> = new Set(["smoke_alarm", "siren", "glass_breaking", "shouting"]);

export async function notifySoundEvent(event: HearEvent, deviceId: string): Promise<void> {
  // PERCEPT-23: a television or music is context too, and the only thing that lets dialogue be listened for.
  noteMediaSound(deviceId, event.class);
  // A3: an ambient (tier A) sound is context only and never notifies.
  if (event.tier === "A") return;
  const device = db.select({ name: devices.name }).from(devices).where(eq(devices.id, deviceId)).get();
  // PERCEPT-32: the same event also earns one robot offer for the device's own adult person.
  noticeOffer(event, deviceId);
  if (!device) return;
  if (SAFETY_CLASSES.has(event.class)) {
    // One notice per owner per event, with no class or label stored anywhere (rule A1).
    const owners = db.select({ id: people.id }).from(people)
      .where(and(eq(people.role, "owner"), isNull(people.deletedAt))).all();
    for (const owner of owners) await trigger("house.sound_event_alarm", { device: device.name }, { recipientId: owner.id });
    return;
  }
  await trigger("house.sound_event", { device: device.name });
}
