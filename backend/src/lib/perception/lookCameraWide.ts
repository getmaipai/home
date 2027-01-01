// SHB-04 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 3): the camera look for a whole area, and every camera look on a bot.
// A person's look across an area is still adult only. On a bot the bot's own see list decides which cameras exist at all (RULES.md rule 0),
// the camera is never moved, and the answer says that a person is there but never who, nor what they look like (I7 as amended).
import type { PersonRow } from "@/types";
import type { HouseDevice } from "@/lib/house/deviceAccess";
import { deviceAccess } from "@/lib/house/deviceAccess";
import type { HouseArea, HouseEntity } from "@/lib/house/registry";
import { peekHouseRegistries } from "@/lib/house/cache";
import { listCameras, pictureFrom, pictureFromChosen } from "@/lib/perception/cameraSource";
import { askPictureBytes, describePictureBytes } from "@/lib/chatPictures";
import { camerasForArea, lookAcross, type Taken } from "@/lib/perception/lookArea";
import { frigateCameraEntities, frigatePicture, frigateSlug, listFrigateCameras } from "@/lib/perception/frigateCameras";

export const BOT_LOOK_SYSTEM = "You report what one home camera picture shows, in one or two plain sentences. Say whether a person, a vehicle, an animal or a package is there and roughly where. If a person is there, say only that a person is there: never who they are, never a name, and nothing about their looks, age, clothes or body. Describe only what is there.";

export type WideLookDeps = {
  registry?: () => { areas: HouseArea[]; entities: HouseEntity[] } | null;
  cameras?: () => string[];
  /** The camera names Frigate has; a home may take its cameras from Home Assistant, from Frigate, or both. */
  frigate?: () => Promise<string[]>;
  take?: (entityId: string) => Promise<Taken>;
  describe?: (bytes: Uint8Array, mediaType: string, onBot: boolean) => Promise<string | null>;
};
export type WideLook = { text: string; failed: boolean; cameras: string[] };

const mediaTypeOf = (bytes: Uint8Array): string => (bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : bytes.slice(0, 4).join(" ") === "231 119 80 114" ? "image/webp" : "image/jpeg");

/** The cameras this bot was given: in the registry (or Frigate) and on the bot's own see list. The admin's choice for the bot
 * is the permission (SHB-12); the household's list of cameras for people is a different choice and is not needed here. */
export function botCameras(bot: HouseDevice, deps: WideLookDeps = {}, frigateNames: readonly string[] = []): Array<{ id: string; name: string }> {
  const registry = (deps.registry ?? peekHouseRegistries)() ?? { areas: [], entities: [] };
  const extra = frigateCameraEntities(frigateNames, registry.entities);
  return [...registry.entities, ...extra].filter((entity) => entity.kind === "camera" && deviceAccess({ device: bot, entity, level: "see" }).allowed).map((entity) => ({ id: entity.id, name: entity.name }));
}

export async function lookCameraWide(input: { actor: PersonRow; bot: HouseDevice | null; area?: string; camera?: string; move?: string; deps?: WideLookDeps }): Promise<WideLook> {
  const deps = input.deps ?? {};
  const onBot = input.bot !== null;
  const house = (deps.registry ?? peekHouseRegistries)();
  const frigateNames = await (deps.frigate ?? listFrigateCameras)().catch(() => [] as string[]);
  if (!house && frigateNames.length === 0) return { text: "I cannot reach the cameras just now. Check Home Assistant or Frigate in Settings, Connections and ask again.", failed: true, cameras: [] };
  const frigate = frigateCameraEntities(frigateNames, house?.entities ?? []);
  const frigateName = new Map(frigateNames.map((name) => [`frigate.${frigateSlug(name)}`, name]));
  const registry = { areas: house?.areas ?? [], entities: [...(house?.entities ?? []), ...frigate] };
  const mine = input.bot ? botCameras(input.bot, deps, frigateNames) : null;
  const added = [...(mine ? mine.map((camera) => camera.id) : (deps.cameras ?? listCameras)()), ...frigate.map((entity) => entity.id)];
  const take = deps.take ?? (async (entityId: string): Promise<Taken> => {
    const fromFrigate = frigateName.get(entityId);
    if (fromFrigate) { const shot = await frigatePicture(fromFrigate); return shot.ok ? { ok: true, bytes: shot.bytes, mediaType: mediaTypeOf(shot.bytes) } : { ok: false }; }
    const taken = input.bot ? await pictureFromChosen(entityId) : await pictureFrom(input.actor, entityId);
    return taken.ok ? { ok: true, bytes: taken.value.bytes, mediaType: mediaTypeOf(taken.value.bytes) } : { ok: false };
  });
  const describe = deps.describe ?? ((bytes: Uint8Array, mediaType: string, bot: boolean) => (bot ? askPictureBytes(bytes, mediaType, BOT_LOOK_SYSTEM, "What does this camera show?") : describePictureBytes(bytes, mediaType)));
  if (onBot && input.move) return { text: "I cannot move a camera from here. Use the MaiPai app.", failed: false, cameras: [] };

  const area = (input.area ?? "").trim();
  if (area) {
    const found = camerasForArea({ area, cameras: added, entities: registry.entities, areas: registry.areas, ...(mine ? { allowed: mine.map((camera) => camera.id) } : {}) });
    // A Frigate camera has no room of its own: it belongs to a place when its name says so ("driveway_gate" is in the driveway).
    const words = area.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word && !["the", "a", "an", "in", "at", "my", "our"].includes(word));
    const allowed = mine ? new Set(mine.map((camera) => camera.id)) : null;
    // SHB-12: a Home Assistant camera counts the same way, so "the driveway" finds "Driveway Left" even when it sits in another area.
    const usable = new Set(added);
    const named = (entity: HouseEntity) => { const parts = `${entity.name} ${entity.id.replace(/^[a-z_]+\./, "")}`.toLowerCase().split(/[^a-z0-9]+/); return words.every((word) => parts.includes(word)); };
    const byName = words.length ? registry.entities.filter((entity) => entity.kind === "camera" && usable.has(entity.id) && (!allowed || allowed.has(entity.id)) && named(entity)).map((entity) => ({ id: entity.id, name: entity.name })) : [];
    if (byName.length) { found.cameras.push(...byName.filter((camera) => !found.cameras.some((have) => have.id === camera.id))); found.area ??= { id: words.join("_"), name: area }; }
    if (!found.area) return { text: "I do not know a place by that name. Say the room or area the way your cameras name it.", failed: false, cameras: [] };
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
