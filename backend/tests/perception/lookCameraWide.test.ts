// SHB-04: the wide camera look. A person's look across an area asks every camera there; on a bot only the cameras the
// bot was given exist, the camera is never moved, and the describer is told to name and describe no person.
import { describe, expect, test } from "bun:test";
import { botCameras, lookCameraWide, BOT_LOOK_SYSTEM, type WideLookDeps } from "@/lib/perception/lookCameraWide";
import type { HouseDevice } from "@/lib/house/deviceAccess";
import type { HouseEntity } from "@/lib/house/registry";
import type { PersonRow } from "@/types";

const cam = (id: string, area: string, name: string): HouseEntity => ({ id, area, kind: "camera", sensitive: "camera", name, state: "idle", deviceClass: null, rgb: null, brightness: null, sceneMembers: null } as HouseEntity);
const entities = [cam("camera.street", "driveway", "Street"), cam("camera.gate", "driveway", "Gate"), cam("camera.patio", "back_yard", "Patio")];
const areas = [{ id: "driveway", name: "Driveway" }, { id: "back_yard", name: "Back Yard" }];
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2]);
const adult = { id: "person-oliver", role: "owner" } as PersonRow;
const bot = (see: string, assignedBand: HouseDevice["assignedBand"] = "adult"): HouseDevice => ({ kind: "robot", assignedBand, see, control: "" });
function deps(over: Partial<WideLookDeps> = {}) {
  const taken: string[] = []; const onBot: boolean[] = [];
  const d: WideLookDeps = { registry: () => ({ areas, entities }), cameras: () => entities.map((entity) => entity.id), take: async (id) => { taken.push(id); return { ok: true, bytes: JPEG, mediaType: "image/jpeg" }; }, describe: async (_bytes, _type, bot) => { onBot.push(bot); return "A car is parked."; }, ...over };
  return { d, taken, onBot };
}

describe("a person's look across an area", () => {
  test("every camera in the area is asked and labeled", async () => {
    const { d, taken, onBot } = deps();
    const out = await lookCameraWide({ actor: adult, bot: null, area: "the driveway", deps: d });
    expect(out).toEqual({ text: "Street: A car is parked. Gate: A car is parked.", failed: false, cameras: ["camera.street", "camera.gate"] });
    expect(taken.sort()).toEqual(["camera.gate", "camera.street"]);
    expect(onBot).toEqual([false, false]);
  });
  test("an unknown place and a place with no camera each say so and take no picture", async () => {
    const { d, taken } = deps({ cameras: () => ["camera.patio"] });
    expect((await lookCameraWide({ actor: adult, bot: null, area: "the moon", deps: d })).text).toContain("I do not know a place by that name");
    expect((await lookCameraWide({ actor: adult, bot: null, area: "driveway", deps: d })).text).toBe("There is no camera I can look through in the Driveway.");
    expect(taken).toEqual([]);
  });
});

describe("a look on a bot", () => {
  test("only the cameras the bot was given exist, for the area and for one camera", async () => {
    const { d, taken, onBot } = deps();
    const rivet = bot("entity:camera.gate,entity:camera.patio");
    expect(botCameras(rivet, d).map((camera) => camera.id)).toEqual(["camera.gate", "camera.patio"]);
    expect(await lookCameraWide({ actor: adult, bot: rivet, area: "driveway", deps: d })).toEqual({ text: "Gate: A car is parked.", failed: false, cameras: ["camera.gate"] });
    expect((await lookCameraWide({ actor: adult, bot: rivet, camera: "camera.street", deps: d })).text).toBe("Say which camera to look through: Gate, Patio.");
    expect((await lookCameraWide({ actor: adult, bot: rivet, camera: "Patio", deps: d })).text).toBe("A car is parked.");
    expect(taken).toEqual(["camera.gate", "camera.patio"]);
    expect(onBot).toEqual([true, true]);
  });
  test("a camera given only by its area does not count, and a child's or guest's robot has none", () => {
    const { d } = deps();
    expect(botCameras(bot("area:driveway"), d)).toEqual([]);
    expect(botCameras(bot("entity:camera.gate", "child"), d)).toEqual([]);
    expect(botCameras(bot("entity:camera.gate", "guest"), d)).toEqual([]);
  });
  test("a bot never moves a camera, and a bot with no camera says so", async () => {
    const { d, taken } = deps();
    expect((await lookCameraWide({ actor: adult, bot: bot("entity:camera.gate"), camera: "Gate", move: "left", deps: d })).text).toBe("I cannot move a camera from here. Use the MaiPai app.");
    expect((await lookCameraWide({ actor: adult, bot: bot("entity:light.x"), deps: d })).text).toBe("There is no camera I can look through from here.");
    expect(taken).toEqual([]);
  });
  test("the bot's describer is told to name and describe no person", () => {
    expect(BOT_LOOK_SYSTEM).toContain("never who they are");
    expect(BOT_LOOK_SYSTEM).toContain("nothing about their looks");
  });
});
