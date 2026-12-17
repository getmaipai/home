import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { SOUND_CLASSES } from "@maipai/spec/sound/ts/soundEvents.js";
import { trigger } from "@/lib/notifications";
import type { HearEvent } from "@/lib/hear";
import { noticeOffer } from "@/lib/perception/noticeOffer";

export async function notifySoundEvent(event: HearEvent, deviceId: string): Promise<void> {
  // A3: an ambient (tier A) sound is context only and never notifies.
  if (event.tier === "A") return;
  const device = db.select({ name: devices.name }).from(devices).where(eq(devices.id, deviceId)).get();
  const label = SOUND_CLASSES.classes.find((item) => item.id === event.class)?.label;
  // PERCEPT-32: the same event also earns one robot offer for the device's own adult person.
  noticeOffer(event, deviceId);
  if (!device || !label) return;
  await trigger(event.tier === "E" ? "house.sound_event_alarm" : "house.sound_event", { label, device: device.name });
}
