import { currentPlace } from "@/lib/placeRoom";
import { recordSighting } from "@/lib/placeMemory";
import { placeThingWeight, canonicalPlaceLabel } from "@/lib/placeLabels";
import { robotBearingOffset } from "@/lib/findAim";
import { directionOf, type Geometry, type Pose } from "@/lib/findThing";
import { geometryOf } from "@/lib/robotGeometry";
import { robotVisionMode } from "@/lib/robotVision";
import { recognize } from "@/lib/perception/recognize";

let recognizePicture: typeof recognize = recognize;
export function __setPlaceSightingRecognizeForTests(next: typeof recognize | null): void { recognizePicture = next ?? recognize; }

const lastNoted = new Map<string, number>();
const sourceOf = (id: string) => `source-robot-${id.replace(/[^a-z0-9-]/g, "-").toLowerCase()}`;

export async function noteOrdinaryPicture(deviceId: string, jpeg: Uint8Array, pose: Pose, given?: { geometry?: Geometry; now?: () => number; recognize?: typeof recognize; /** A look taken to learn the room is not held to the once-a-minute limit. */ deliberate?: true }): Promise<void> {
  try {
    const mode = robotVisionMode(deviceId);
    const place = currentPlace(deviceId);
    const geometry = given?.geometry ?? geometryOf(deviceId);
    if (mode === "none" || !place || !geometry) return;
    const now = given?.now ?? Date.now;
    const at = now();
    if (!given?.deliberate && at - (lastNoted.get(deviceId) ?? -Infinity) < 60_000) return;
    lastNoted.set(deviceId, at);
    const result = await (given?.recognize ?? recognizePicture)({ source_id: sourceOf(deviceId), media: { kind: "inline" }, context: { surface: "robot", asker_id: null, want: ["objects"], deadline_ms: 5000, learn: false } }, jpeg, { geometry, pose });
    const things = result.objects.filter((one) => one.box && one.label !== "person" && one.label !== "dog" && one.label !== "cat" && placeThingWeight(one.label) >= 0.4).map((one) => ({ label: canonicalPlaceLabel(one.label), class: "object" as const, ...directionOf(one.box as [number, number, number, number], pose, geometry), source_id: sourceOf(deviceId), score: one.score, box: one.box }));
    if (things.length) recordSighting(place.placeId, { views: [], things }, new Date(at).toISOString(), { offsetDeg: robotBearingOffset(deviceId) });
  } catch { /* an ordinary picture never delays or fails the robot's answer */ }
}

export function __resetPlaceSightingsForTests(): void { lastNoted.clear(); }
