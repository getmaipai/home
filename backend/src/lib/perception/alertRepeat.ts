// SHB-05: a camera alert is told once per tracked object and once per quiet area.
// See docs/design/smart-home-bots-and-cameras-2026-12-31.md section 4.

export type Sighting = {
  ruleId: string;
  scope: string;
  objectId: string;
  moving: boolean;
  trigger: "entered" | "present";
  rearmSeconds: number;
  now: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function createRepeatGuard(): {
  shouldAlert(sighting: Sighting): boolean;
  seed(objects: Array<{ ruleId: string; scope: string; objectId: string }>, now: number): void;
  repeatKey(sighting: Pick<Sighting, "ruleId" | "objectId">): string;
  size(): number;
  prune(now: number): void;
} {
  const told = new Map<string, number>();
  const activity = new Map<string, number>();

  const repeatKey = ({ ruleId, objectId }: Pick<Sighting, "ruleId" | "objectId">) => `${ruleId}:${objectId}`;
  const activityKey = ({ ruleId, scope }: Pick<Sighting, "ruleId" | "scope">) => `${ruleId}|${scope}`;
  const countsAsActivity = ({ moving, trigger }: Sighting) => (trigger === "entered" ? moving : true);

  return {
    repeatKey,
    size: () => told.size,
    seed(objects, now) {
      for (const object of objects) {
        told.set(repeatKey(object), now);
        activity.set(activityKey(object), now);
      }
    },
    prune(now) {
      for (const [key, lastSeen] of told) if (now - lastSeen > DAY_MS) told.delete(key);
    },
    shouldAlert(sighting) {
      const key = repeatKey(sighting);
      const active = countsAsActivity(sighting);
      const area = activityKey(sighting);

      const previous = told.get(key);
      if (previous !== undefined) {
        told.set(key, sighting.now);
        if (active) activity.set(area, sighting.now);
        return false;
      }

      if (!active) return false;

      const lastActivity = activity.get(area);
      const quiet = lastActivity === undefined || sighting.now - lastActivity >= sighting.rearmSeconds * 1000;
      told.set(key, sighting.now);
      activity.set(area, sighting.now);
      return quiet;
    },
  };
}
