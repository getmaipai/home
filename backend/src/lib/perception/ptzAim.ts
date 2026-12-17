// PERCEPT-44 (rule I7): an adult asks a listed PTZ camera to turn, and it takes one step through Home Assistant's onvif.ptz service.
// Only asked moves happen here; unasked movement belongs to rule I9 and is not built. Nothing calls this yet: no route and no setting point at it.
import { CAMERA_TIMEOUT_MS, cameraFetch, homeConnection, requireAdultActor, requireCameraAdded } from "./cameraSource";

/** One relative step per direction, mapped to the fields onvif.ptz understands. */
const DIRECTIONS = {
  left: { pan: "LEFT" },
  right: { pan: "RIGHT" },
  up: { tilt: "UP" },
  down: { tilt: "DOWN" },
  zoom_in: { zoom: "ZOOM_IN" },
  zoom_out: { zoom: "ZOOM_OUT" },
} as const;

export type AimDirection = keyof typeof DIRECTIONS;

/** Move a listed camera one step because an adult asked. Refused for a child or teen, for a camera nobody added, for any other
 * direction, and for any answer Home Assistant gives that is not ok. */
export async function aimCamera(actor: Parameters<typeof requireAdultActor>[0], entityId: string, direction: AimDirection): Promise<{ ok: true } | { ok: false; error: string }> {
  const adultGate = requireAdultActor(actor);
  if (!adultGate.ok) return adultGate;
  const added = requireCameraAdded(entityId);
  if (!added.ok) return added;
  const step = DIRECTIONS[direction];
  if (!step) {
    return { ok: false, error: `Unknown direction "${String(direction)}". Use left, right, up, down, zoom_in or zoom_out.` };
  }
  const connection = homeConnection();
  if (!connection.ok) return connection;

  const url = `${connection.baseUrl}/api/services/onvif/ptz`;
  let response: Response;
  try {
    response = await cameraFetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${connection.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ entity_id: entityId, ...step, move_mode: "RelativeMove" }),
      signal: AbortSignal.timeout(CAMERA_TIMEOUT_MS),
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Home Assistant did not answer at ${url}: ${why}. Check that the instance is running and reachable, then ask again.` };
  }

  if (!response.ok) {
    return { ok: false, error: `Home Assistant answered with status ${response.status} for ${entityId}. Check that the camera supports PTZ and that the saved access token still works, then ask again.` };
  }

  return { ok: true };
}