import { currentPlace, notePlaceChecked, placeUnchecked } from "@/lib/placeRoom";
import { recordSighting, robotSourceId, screenKind, thingsFoundAgain, type ScreenKind } from "@/lib/placeMemory";
import { placeThingWeight, canonicalPlaceLabel } from "@/lib/placeLabels";
import { robotBearingOffset, setRobotBearingOffset } from "@/lib/findAim";
import { directionOf, type Geometry, type Pose } from "@/lib/findThing";
import { geometryOf } from "@/lib/robotGeometry";
import { robotVisionMode } from "@/lib/robotVision";
import { recognize } from "@/lib/perception/recognize";

let recognizePicture: typeof recognize = recognize;
export function __setPlaceSightingRecognizeForTests(next: typeof recognize | null): void { recognizePicture = next ?? recognize; }

const lastNoted = new Map<string, number>();

/** One thing a look showed, with its bearing from the bot's own front. */
export interface LookedThing { label: string; bearing_deg: number; screen: ScreenKind | null }

/** Looks at one picture from a bot: what stands where, from the bot's own front. The room it stands in learns the things a room is
 * known by (P1: records only). A place read back after a restart is checked here too: two things found where the records have them
 * settle which way the bot faces. Empty when the camera is off for this bot or nothing is known about its camera. */
export async function lookedAt(deviceId: string, jpeg: Uint8Array, pose: Pose, given?: { geometry?: Geometry; now?: () => number; recognize?: typeof recognize }): Promise<LookedThing[]> {
  const geometry = given?.geometry ?? geometryOf(deviceId);
  if (robotVisionMode(deviceId) === "none" || !geometry) return [];
  const at = (given?.now ?? Date.now)();
  const result = await (given?.recognize ?? recognizePicture)({ source_id: robotSourceId(deviceId), media: { kind: "inline" }, context: { surface: "robot", asker_id: null, want: ["objects"], deadline_ms: 5000, learn: false } }, jpeg, { geometry, pose });
  const seen = result.objects.filter((one) => one.box && one.label !== "person" && one.label !== "dog" && one.label !== "cat")
    .map((one) => ({ label: canonicalPlaceLabel(one.label), class: "object" as const, ...directionOf(one.box as [number, number, number, number], pose, geometry), source_id: robotSourceId(deviceId), score: one.score, box: one.box }));
  const place = currentPlace(deviceId);
  const things = seen.filter((one) => placeThingWeight(one.label) >= 0.4);
  if (place && things.length) {
    if (placeUnchecked(deviceId)) {
      // Which way the bot faces is worked out from this look instead of taken on trust. A look that does not find two known things
      // writes nothing: the bot may have been moved while the hub was down, and this room's records are not its to change yet.
      if (thingsFoundAgain(place.placeId, things) >= 2) {
        const counts = recordSighting(place.placeId, { views: [], things }, new Date(at).toISOString(), { looked: [] });
        setRobotBearingOffset(deviceId, counts.offsetDeg);
        notePlaceChecked(deviceId);
      }
    } else recordSighting(place.placeId, { views: [], things }, new Date(at).toISOString(), { offsetDeg: robotBearingOffset(deviceId) });
  }
  return seen.map((one) => ({ label: one.label, bearing_deg: one.bearing_deg, screen: screenKind(one.label) }));
}

export async function noteOrdinaryPicture(deviceId: string, jpeg: Uint8Array, pose: Pose, given?: { geometry?: Geometry; now?: () => number; recognize?: typeof recognize; /** A look taken to learn the room is not held to the once-a-minute limit. */ deliberate?: true }): Promise<void> {
  try {
    if (!currentPlace(deviceId)) return;
    const at = (given?.now ?? Date.now)();
    if (!given?.deliberate && at - (lastNoted.get(deviceId) ?? -Infinity) < 60_000) return;
    lastNoted.set(deviceId, at);
    await lookedAt(deviceId, jpeg, pose, given);
  } catch { /* an ordinary picture never delays or fails the robot's answer */ }
}

export function __resetPlaceSightingsForTests(): void { lastNoted.clear(); }
