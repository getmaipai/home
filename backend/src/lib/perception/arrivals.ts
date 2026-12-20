// Tracks recent face sightings so the home layer can decide a named arrival; the robot's own gesture greeting is decided elsewhere.

const WINDOW_MS = 90_000;
const GREET_COOLDOWN_MS = 4 * 3600_000;

type Sighting = { personId: string; name: string };

const sightingsByDevice = new Map<string, Map<string, number[]>>();
const lastGreetedAt = new Map<string, number>();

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
    const wasSingleLiveSighting = live.length === 1;
    live.push(now);
    byPerson.set(personId, live);

    const greetedAt = lastGreetedAt.get(personId);
    const mayGreet = greetedAt === undefined || now - greetedAt >= GREET_COOLDOWN_MS;
    if (wasSingleLiveSighting && mayGreet) {
      arrivals.push({ personId, name });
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
}