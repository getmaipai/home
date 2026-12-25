// Tracks recent face sightings so the home layer can decide a named arrival; the robot's own gesture greeting is decided elsewhere.

const WINDOW_MS = 90_000;
// A person who leaves and comes back an hour and a half later is greeted again (shorter, see greetingLine); never on every glance.
const GREET_COOLDOWN_MS = 90 * 60_000;

type Sighting = { personId: string; name: string; awayMs?: number };

const sightingsByDevice = new Map<string, Map<string, number[]>>();
const lastGreetedAt = new Map<string, number>();
const lastSeenAt = new Map<string, number>();
/** How long each person was out of view before the stay they are in now began. */
const awayBeforeStay = new Map<string, number | undefined>();

export function noteFaces(deviceId: string, names: Sighting[], now: number): Sighting[] {
  let byPerson = sightingsByDevice.get(deviceId);
  if (!byPerson) {
    byPerson = new Map();
    sightingsByDevice.set(deviceId, byPerson);
  }

  for (const [personId, times] of byPerson) {
    const kept = times.filter((t) => now - t <= WINDOW_MS);
    if (kept.length === 0) {
      byPerson.delete(personId);
    } else {
      byPerson.set(personId, kept);
    }
  }

  const arrivals: Sighting[] = [];
  for (const { personId, name } of names) {
    const live = byPerson.get(personId) ?? [];
    const before = lastSeenAt.get(personId);
    if (live.length === 0) awayBeforeStay.set(personId, before === undefined ? undefined : Math.max(0, now - before));
    lastSeenAt.set(personId, now);
    const wasSingleLiveSighting = live.length === 1;
    live.push(now);
    byPerson.set(personId, live);

    const greetedAt = lastGreetedAt.get(personId);
    const mayGreet = greetedAt === undefined || now - greetedAt >= GREET_COOLDOWN_MS;
    if (wasSingleLiveSighting && mayGreet) {
      arrivals.push({ personId, name, ...(awayBeforeStay.get(personId) === undefined ? {} : { awayMs: awayBeforeStay.get(personId)! }) });
    }
  }
  return arrivals;
}

export function markGreeted(personId: string, now: number): void {
  lastGreetedAt.set(personId, now);
}

export function __resetArrivalsForTests(): void {
  sightingsByDevice.clear();
  lastGreetedAt.clear();
  lastSeenAt.clear();
  awayBeforeStay.clear();
}