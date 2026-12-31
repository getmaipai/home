// SHB-04 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 3): the camera look for a whole area, and every camera look on a bot.
// A person's look across an area is still adult only. On a bot the bot's own see list decides which cameras exist at all (RULES.md rule 0),
// the camera is never moved, and the answer says that a person is there but never who, nor what they look like (I7 as amended).
import type { PersonRow } from "@/types";
import type { HouseDevice } from "@/lib/house/deviceAccess";
import { deviceAccess } from "@/lib/house/deviceAccess";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import { peekHouseRegistries } from "@/lib/house/cache";
import { listCameras, pictureFrom, pictureFromAdded } from "@/lib/perception/cameraSource";
import { askPictureBytes, describePictureBytes } from "@/lib/chatPictures";
import { camerasForArea, lookAcross, type Taken } from "@/lib/perception/lookArea";

export const BOT_LOOK_SYSTEM = "You report what one home camera picture shows, in one or two plain sentences. Say whether a person, a vehicle, an animal or a package is there and roughly where. If a person is there, say only that a person is there: never who they are, never a name, and nothing about their looks, age, clothes or body. Describe only what is there.";

export type WideLookDeps = {
  registry?: () => { areas: HouseArea[]; entities: HouseEntity[] } | null;
  cameras?: () => string[];
  take?: (entityId: string) => Promise<Taken>;
  describe?: (bytes: Uint8Array, mediaType: string, onBot: boolean) => Promise<string | null>;
};
export type WideLook = { text: string; failed: boolean; cameras: string[] };

const mediaTypeOf = (bytes: Uint8Array): string => (bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : bytes.slice(0, 4).join(" ") === "231 119 80 114" ? "image/webp" : "image/jpeg");

/** The cameras this bot was given: added to the home, in the registry, and on the bot's own see list. */
export function botCameras(bot: HouseDevice, deps: WideLookDeps = {}): Array<{ id: string; name: string }> {
  const registry = (deps.registry ?? peekHouseRegistries)();
  if (!registry) return [];
  const added = new Set((deps.cameras ?? listCameras)());
  return registry.entities.filter((entity) => entity.kind === "camera" && added.has(entity.id) && deviceAccess({ device: bot, entity, level: "see" }).allowed).map((entity) => ({ id: entity.id, name: entity.name }));
}

export async function lookCameraWide(input: { actor: PersonRow; bot: HouseDevice | null; area?: string; camera?: string; move?: string; deps?: WideLookDeps }): Promise<WideLook> {
  const deps = input.deps ?? {};
  const onBot = input.bot !== null;
  const registry = (deps.registry ?? peekHouseRegistries)();
  if (!registry) return { text: "I cannot reach Home Assistant just now. Check the connection in Settings, Connections and ask again.", failed: true, cameras: [] };
  const added = (deps.cameras ?? listCameras)();
  const mine = input.bot ? botCameras(input.bot, deps) : null;
  const take = deps.take ?? (async (entityId: string): Promise<Taken> => {
    const taken = input.bot ? await pictureFromAdded(entityId) : await pictureFrom(input.actor, entityId);
    return taken.ok ? { ok: true, bytes: taken.value.bytes, mediaType: mediaTypeOf(taken.value.bytes) } : { ok: false };
  });
  const describe = deps.describe ?? ((bytes: Uint8Array, mediaType: string, bot: boolean) => (bot ? askPictureBytes(bytes, mediaType, BOT_LOOK_SYSTEM, "What does this camera show?") : describePictureBytes(bytes, mediaType)));
  if (onBot && input.move) return { text: "I cannot move a camera from here. Use the MaiPai app.", failed: false, cameras: [] };

  const area = (input.area ?? "").trim();
  if (area) {
    const found = camerasForArea({ area, cameras: added, entities: registry.entities, areas: registry.areas, ...(mine ? { allowed: mine.map((camera) => camera.id) } : {}) });
    if (!found.area) return { text: "I do not know a place by that name. Say the room or area the way Home Assistant names it.", failed: false, cameras: [] };
    if (found.cameras.length === 0) return { text: `There is no camera I can look through in the ${found.area.name}.`, failed: false, cameras: [] };
    const out = await lookAcross({ cameras: found.cameras, take, describe: (bytes, mediaType) => describe(bytes, mediaType, onBot) });
    return { text: out.text, failed: out.answered.length === 0, cameras: out.answered };
  }

  // One camera on a bot: only a camera this bot was given, by id or by its name.
  const asked = (input.camera ?? "").trim().toLowerCase();
  const list = mine ?? [];
  const chosen = list.find((camera) => camera.id.toLowerCase() === asked || camera.name.toLowerCase() === asked) ?? (list.length === 1 && !asked ? list[0] : undefined);
  if (!chosen) return { text: list.length ? `Say which camera to look through: ${list.map((camera) => camera.name).join(", ")}.` : "There is no camera I can look through from here.", failed: false, cameras: [] };
  const out = await lookAcross({ cameras: [chosen], take, describe: (bytes, mediaType) => describe(bytes, mediaType, onBot) });
  return { text: out.answered.length ? out.text.slice(chosen.name.length + 2) : "That camera did not answer. Check the Home Assistant connection and ask again.", failed: out.answered.length === 0, cameras: out.answered };
}
