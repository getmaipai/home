// PERCEPT-43 (rule I7): a camera Home Assistant exposes becomes a source Home may look through. An admin adds entity ids to one household key,
// an adult asks for a picture, and the bytes come back as an ordinary observation. Nothing is written to disk and nothing is logged: the
// picture lives only in the caller's hands, so a household that never saves a frame keeps none.
import { peekFrigateCameras } from "@/lib/perception/frigateCameras";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { isOwnerOrAdmin } from "@/lib/access";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { takeIn, type Observation } from "./intake";

/** The household key holding the comma-separated camera entity list (settings/perceptionKeys.ts). */
const CAMERAS_KEY = "perception.cameras";
/** A Home Assistant camera entity id: the domain plus a lowercase name. Anything else is not a camera this can ask. */
const CAMERA_ENTITY = /^camera\.[a-z0-9_]+$/;
/** Five seconds: a camera proxy on a slow hub either answers or is not there right now. */
const TIMEOUT_MS = 5_000;
/** Four megabytes, the ceiling one still frame may reach before it is refused. */
const MAX_BYTES = 4 * 1024 * 1024;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let testFetch: FetchLike | null = null;

/** Test seam: answer camera requests from a stub instead of the network. Pass null to go back to real fetches. */
export function __setCameraFetchForTests(fn: FetchLike | null): void {
  testFetch = fn;
}

function doFetch(url: string, init?: RequestInit): Promise<Response> {
  return testFetch ? testFetch(url, init) : fetch(url, init);
}

/** Ask Home Assistant through the same seam pictures use, so tests stub one place. */
export function cameraFetch(url: string, init?: RequestInit): Promise<Response> {
  return doFetch(url, init);
}

/** Five seconds, shared by every camera call so a slow hub either answers or is not there right now. */
export const CAMERA_TIMEOUT_MS = TIMEOUT_MS;

/** The adult-only gate: only an adult may drive a camera. Returns a refusal a caller can hand back as-is. */
export function requireAdultActor(actor: PersonRow): { ok: true } | { ok: false; error: string } {
  if (speakerAgeBand(actor, new Date()) !== "adult") {
    return { ok: false, error: "Only an adult can work with a camera. Have an adult ask instead." };
  }
  return { ok: true };
}

/** The `look_camera` offer gate: an adult speaker on an adult turn with at least one camera added. */
export function lookCameraAllowed(actor: PersonRow, band: AgeBand): boolean {
  // SHB-04: the cameras may come from Home Assistant (the added list) or from Frigate.
  return requireAdultActor(actor).ok && isAdultBand(band) && (listCameras().length > 0 || peekFrigateCameras().length > 0);
}

/** Check that an entity id is on this home's camera list. Returns a refusal naming the entity when it is not. */
export function requireCameraAdded(entityId: string): { ok: true } | { ok: false; error: string } {
  if (!listCameras().includes(entityId)) {
    return { ok: false, error: `${entityId} is not one of this home's cameras yet. An owner or admin has to add it first.` };
  }
  return { ok: true };
}

/** The saved Home Assistant URL and access token, trimmed, with refusals that say where to fix them. */
export function homeConnection(): { ok: true; baseUrl: string; accessToken: string } | { ok: false; error: string } {
  const baseUrl = getHouseholdSettingValue("home.base_url");
  const accessToken = getHouseholdSettingValue("home.access_token");
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    return { ok: false, error: "Home Assistant has no URL saved, so its camera cannot be reached. Open Settings, Connections, and save the Home Assistant URL." };
  }
  if (typeof accessToken !== "string" || accessToken.trim().length === 0) {
    return { ok: false, error: "Home Assistant has no access token saved, so its camera cannot be reached. Open Settings, Connections, and save the Home Assistant access token." };
  }
  return { ok: true, baseUrl: baseUrl.trim().replace(/\/+$/, ""), accessToken: accessToken.trim() };
}

/** The entity ids an admin added, in the order they typed them. Empty until someone adds one. */
export function listCameras(): string[] {
  const raw = getHouseholdSettingValue(CAMERAS_KEY);
  if (typeof raw !== "string") return [];
  return raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

function writeCameras(entityIds: string[]): { ok: true } | { ok: false; error: string } {
  const written = setHouseholdSettingValue(CAMERAS_KEY, entityIds.join(", "));
  return written.ok ? { ok: true } : { ok: false, error: written.error };
}

/** Add one camera entity to the household's list. Only an owner or admin may change it; adding a camera twice keeps one entry. */
export function addCamera(actor: PersonRow, entityId: string): { ok: true } | { ok: false; error: string } {
  if (!isOwnerOrAdmin(actor)) return { ok: false, error: "Only an owner or admin can add a camera. Ask one of them." };
  if (!CAMERA_ENTITY.test(entityId)) return { ok: false, error: `That is not a camera entity. Use the id Home Assistant shows, like camera.hallway.` };
  const current = listCameras();
  if (current.includes(entityId)) return { ok: true };
  return writeCameras([...current, entityId]);
}

/** Take one camera entity off the household's list. Removing a camera that is not on the list changes nothing. */
export function removeCamera(actor: PersonRow, entityId: string): { ok: true } | { ok: false; error: string } {
  if (!isOwnerOrAdmin(actor)) return { ok: false, error: "Only an owner or admin can remove a camera. Ask one of them." };
  if (!CAMERA_ENTITY.test(entityId)) return { ok: false, error: `That is not a camera entity. Use the id Home Assistant shows, like camera.hallway.` };
  return writeCameras(listCameras().filter((entry) => entry !== entityId));
}

/** One picture from an added camera, taken because an adult asked. Refused for a child or teen, for a camera nobody added, and for any
 * answer Home Assistant gives that is not an image under four megabytes. */
export async function pictureFrom(actor: PersonRow, entityId: string): Promise<{ ok: true; value: Observation } | { ok: false; error: string }> {
  const adultGate = requireAdultActor(actor);
  if (!adultGate.ok) return adultGate;
  return pictureFromAdded(entityId);
}

/** One picture from an added camera with no check on who asked. The caller has already decided that: an adult (`pictureFrom`),
 * or a bot an admin gave this camera (SHB-04, RULES.md rule 0). */
export async function pictureFromAdded(entityId: string): Promise<{ ok: true; value: Observation } | { ok: false; error: string }> {
  const added = requireCameraAdded(entityId);
  if (!added.ok) return added;
  return pictureFromChosen(entityId);
}

/** One picture from a camera an admin chose for a bot in its own list (SHB-12, RULES.md rule 0). That choice is the permission:
 * the camera does not also have to be on the household's list of cameras for people. The caller has checked the bot's list. */
export async function pictureFromChosen(entityId: string): Promise<{ ok: true; value: Observation } | { ok: false; error: string }> {
  const connection = homeConnection();
  if (!connection.ok) return connection;

  const url = `${connection.baseUrl}/api/camera_proxy/${entityId}`;
  let response: Response;
  try {
    response = await doFetch(url, { headers: { authorization: `Bearer ${connection.accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Home Assistant did not answer at ${url}: ${why}. Check that the instance is running and reachable, then ask again.` };
  }

  if (!response.ok) {
    return { ok: false, error: `Home Assistant answered with status ${response.status} for ${entityId}. Check that the entity exists and that the saved access token still works, then ask again.` };
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) {
    return { ok: false, error: `Home Assistant sent "${contentType || "no content type"}" instead of a picture for ${entityId}. Open the entity in Home Assistant and confirm it is a camera, then ask again.` };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    return { ok: false, error: `Home Assistant sent an empty picture for ${entityId}. Wait a moment and ask again.` };
  }
  if (bytes.byteLength > MAX_BYTES) {
    return { ok: false, error: `Home Assistant sent ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB for ${entityId}, over the 4 MB limit. Lower that camera's image quality in Home Assistant, then ask again.` };
  }

  return { ok: true, value: takeIn({ id: `source-${entityId.replace(/[._]/g, "-")}`, kind: "fixed_camera", can: { see: true, hear: false, aim: "none", over_time: false } }, { media: "picture", at: new Date().toISOString(), bytes }) };
}
