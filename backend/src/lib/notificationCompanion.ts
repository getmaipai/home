import type { PersonRow } from "@/types";

export interface NotificationCompanion { id: string; display_name: string }
type Resolver = (person: PersonRow) => NotificationCompanion | null;
let resolver: Resolver = () => null;

/** Installed by the companion app at startup to keep notifications independent of its module graph. */
export function registerNotificationCompanionResolver(next: Resolver): void {
  resolver = next;
}

export function notificationCompanionFor(person: PersonRow): NotificationCompanion | null {
  return resolver(person);
}

type ByIdResolver = (companionId: string) => NotificationCompanion | null;
let byId: ByIdResolver = () => null;

/** COMP-03: installed with the resolver above; names a companion a task carried, or null when it is gone from this Home. */
export function registerNotificationSenderResolver(next: ByIdResolver): void {
  byId = next;
}

export function notificationSenderById(companionId: string): NotificationCompanion | null {
  return byId(companionId);
}
