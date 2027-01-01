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
  const d: WideLookDeps = { frigate: async () => [], registry: () => ({ areas, entities }), cameras: () => entities.map((entity) => entity.id), take: async (id) => { taken.push(id); return { ok: true, bytes: JPEG, mediaType: "image/jpeg" }; }, describe: async (_bytes, _type, bot) => { onBot.push(bot); return "A car is parked."; }, ...over };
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

describe("cameras that come from Frigate", () => {
  const frigate = async () => ["driveway_street", "driveway_gate", "patio", "gate"];
  test("a home with only Frigate looks across the cameras whose names say the place", async () => {
    const { d, taken } = deps({ registry: () => null, cameras: () => [], frigate });
    const out = await lookCameraWide({ actor: adult, bot: null, area: "the driveway", deps: d });
    expect(out.text).toBe("Driveway street: A car is parked. Driveway gate: A car is parked.");
    expect(taken.sort()).toEqual(["frigate.driveway_gate", "frigate.driveway_street"]);
  });
  test("a Frigate camera Home Assistant already has is one camera, not two, and both sources answer one question", async () => {
    const { d } = deps({ frigate });
    const out = await lookCameraWide({ actor: adult, bot: null, area: "driveway", deps: d });
    expect(out.cameras).toEqual(["camera.street", "camera.gate", "frigate.driveway_street", "frigate.driveway_gate"]);
    expect(out.text).not.toContain("Gate: A car is parked. Gate:");
  });
  test("a bot sees a Frigate camera only when it was given it", async () => {
    const { d } = deps({ registry: () => null, cameras: () => [], frigate });
    expect(botCameras(bot("entity:frigate.driveway_gate"), d, await frigate()).map((camera) => camera.id)).toEqual(["frigate.driveway_gate"]);
    expect((await lookCameraWide({ actor: adult, bot: bot("entity:frigate.driveway_gate"), area: "driveway", deps: d })).cameras).toEqual(["frigate.driveway_gate"]);
  });
  test("neither source answering says so", async () => {
    const { d } = deps({ registry: () => null, cameras: () => [], frigate: async () => [] });
    expect((await lookCameraWide({ actor: adult, bot: null, area: "driveway", deps: d })).failed).toBe(true);
  });
});

describe("the Frigate camera list", () => {
  test("is read from Frigate's own setup, skips a camera turned off, and is kept for a minute", async () => {
    const { listFrigateCameras, peekFrigateCameras, frigatePicture, __resetFrigateCamerasForTests } = await import("@/lib/perception/frigateCameras");
    __resetFrigateCamerasForTests();
    const paths: string[] = [];
    const session = { request: async (path: string) => { paths.push(path); return path === "/api/config" ? { ok: true, status: 200, text: JSON.stringify({ cameras: { patio: {}, driveway_gate: { enabled: true }, attic: { enabled: false } } }) } : { ok: true, status: 200, bytes: JPEG }; } };
    expect(peekFrigateCameras({ session, now: () => 1_000 })).toEqual([]);
    expect(await listFrigateCameras({ session, now: () => 1_000 })).toEqual(["driveway_gate", "patio"]);
    expect(await listFrigateCameras({ session, now: () => 30_000 })).toEqual(["driveway_gate", "patio"]);
    expect(peekFrigateCameras({ session, now: () => 30_000 })).toEqual(["driveway_gate", "patio"]);
    expect(paths.filter((path) => path === "/api/config").length).toBeLessThanOrEqual(2);
    expect(await frigatePicture("driveway_gate", { session })).toEqual({ ok: true, bytes: JPEG });
    expect(paths.at(-1)).toBe("/api/driveway_gate/latest.jpg?h=720");
    __resetFrigateCamerasForTests();
  });
});

// SHB-12: found on the live hub. A camera chosen for a bot in its own list is the bot's to look through, whether or not it is also
// on the household's list of cameras for people; and a place finds Home Assistant cameras by their names, not only by their area.
describe("SHB-12: the bot's own list is the camera permission, and a place matches camera names", () => {
  const outside = [cam("camera.driveway_left", "outside", "Driveway Left"), cam("camera.driveway_right", "outside", "Driveway Right"), cam("camera.porch", "outside", "Porch")];
  const yard = [{ id: "outside", name: "Outside" }];
  test("a chosen camera that is not on the household's camera list is still the bot's", async () => {
    const { d, taken } = deps({ cameras: () => [] });
    const rivet = bot("entity:camera.gate");
    expect(botCameras(rivet, d).map((camera) => camera.id)).toEqual(["camera.gate"]);
    const out = await lookCameraWide({ actor: adult, bot: rivet, area: "driveway", deps: d });
    expect(out.cameras).toEqual(["camera.gate"]);
    expect(taken).toEqual(["camera.gate"]);
  });
  test("\"the driveway\" finds the cameras named for it when no area has that name, and only the ones the bot was given", async () => {
    const { d, taken } = deps({ cameras: () => [], registry: () => ({ areas: yard, entities: outside }) });
    const out = await lookCameraWide({ actor: adult, bot: bot("entity:camera.driveway_left, entity:camera.driveway_right, entity:camera.porch"), area: "the driveway", deps: d });
    expect(out.cameras.sort()).toEqual(["camera.driveway_left", "camera.driveway_right"]);
    expect(taken.sort()).toEqual(["camera.driveway_left", "camera.driveway_right"]);
    const one = await lookCameraWide({ actor: adult, bot: bot("entity:camera.driveway_left"), area: "driveway", deps: d });
    expect(one.cameras).toEqual(["camera.driveway_left"]);
  });
  test("a person's look still needs the camera on the household's list", async () => {
    const { d, taken } = deps({ cameras: () => [], registry: () => ({ areas: yard, entities: outside }) });
    const out = await lookCameraWide({ actor: adult, bot: null, area: "driveway", deps: d });
    expect(out.cameras).toEqual([]);
    expect(taken).toEqual([]);
  });
});
