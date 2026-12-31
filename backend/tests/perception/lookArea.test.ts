// SHB-04 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 3): one question, every camera in an area.
// "Is anyone in the driveway" looks through all the driveway cameras at once and says which one, if any, did not answer.
import { describe, expect, test } from "bun:test";
import { camerasForArea, lookAcross } from "../../src/lib/perception/lookArea.js";

const areas = [{ id: "driveway", name: "Driveway", aliases: ["front drive"] }, { id: "back_yard", name: "Back Yard" }];
const entities = [
  { id: "camera.street", area: "driveway", name: "Street" }, { id: "camera.gate", area: "driveway", name: "Gate" },
  { id: "camera.garage", area: "driveway", name: "Garage" }, { id: "camera.side", area: "driveway", name: "Side" },
  { id: "camera.patio", area: "back_yard", name: "Patio" }, { id: "camera.hidden", area: "driveway", name: "Hidden" },
  { id: "light.driveway", area: "driveway", name: "Driveway light" },
];
const added = ["camera.street", "camera.gate", "camera.garage", "camera.side", "camera.patio"];
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2]);

describe("which cameras an area means", () => {
  test("every added camera in the named area, by name or alias, and nothing else", () => {
    expect(camerasForArea({ area: "the driveway", cameras: added, entities, areas })).toEqual({ area: { id: "driveway", name: "Driveway" }, cameras: [{ id: "camera.street", name: "Street" }, { id: "camera.gate", name: "Gate" }, { id: "camera.garage", name: "Garage" }, { id: "camera.side", name: "Side" }] });
    expect(camerasForArea({ area: "front drive", cameras: added, entities, areas }).cameras).toHaveLength(4);
  });
  test("an allowed list narrows it (a bot sees only the cameras it was given)", () => {
    expect(camerasForArea({ area: "driveway", cameras: added, entities, areas, allowed: ["camera.gate", "camera.patio"] }).cameras).toEqual([{ id: "camera.gate", name: "Gate" }]);
  });
  test("an unknown area, or an area with no added camera, is empty", () => {
    expect(camerasForArea({ area: "the moon", cameras: added, entities, areas })).toEqual({ area: null, cameras: [] });
    expect(camerasForArea({ area: "back yard", cameras: ["camera.street"], entities, areas })).toEqual({ area: { id: "back_yard", name: "Back Yard" }, cameras: [] });
  });
});

describe("looking through several cameras at once", () => {
  const four = [{ id: "camera.street", name: "Street" }, { id: "camera.gate", name: "Gate" }, { id: "camera.garage", name: "Garage" }, { id: "camera.side", name: "Side" }];
  test("all are asked at the same time and each answer is labeled with its camera", async () => {
    let inFlight = 0; let most = 0;
    const take = async (id: string) => { inFlight += 1; most = Math.max(most, inFlight); await new Promise((resolve) => setTimeout(resolve, 30)); inFlight -= 1; return { ok: true as const, bytes: JPEG, mediaType: "image/jpeg" }; };
    const out = await lookAcross({ cameras: four, take, describe: async (_bytes, _type, id) => (id === "camera.gate" ? "A white car is parked." : "Nothing is moving.") });
    expect(most).toBe(4);
    expect(out.text).toBe("Street: Nothing is moving. Gate: A white car is parked. Garage: Nothing is moving. Side: Nothing is moving.");
    expect(out.answered).toEqual(["camera.street", "camera.gate", "camera.garage", "camera.side"]);
    expect(out.silent).toEqual([]);
  });
  test("a camera that fails or is too slow is named, and the rest still answer", async () => {
    const take = async (id: string) => {
      if (id === "camera.gate") return { ok: false as const };
      if (id === "camera.side") { await new Promise((resolve) => setTimeout(resolve, 200)); }
      return { ok: true as const, bytes: JPEG, mediaType: "image/jpeg" };
    };
    const out = await lookAcross({ cameras: four, take, describe: async () => "Nothing is moving.", timeoutMs: 60 });
    expect(out.text).toBe("Street: Nothing is moving. Garage: Nothing is moving. Gate and Side did not answer.");
    expect(out.silent).toEqual(["camera.gate", "camera.side"]);
  });
  test("a picture with no description counts as not answered; one silent camera reads in the singular", async () => {
    const out = await lookAcross({ cameras: four.slice(0, 2), take: async () => ({ ok: true as const, bytes: JPEG, mediaType: "image/jpeg" }), describe: async (_b, _t, id) => (id === "camera.gate" ? null : "A dog is on the grass.") });
    expect(out.text).toBe("Street: A dog is on the grass. Gate did not answer.");
  });
  test("no camera answered", async () => {
    const out = await lookAcross({ cameras: four.slice(0, 2), take: async () => ({ ok: false as const }), describe: async () => "x" });
    expect(out.text).toBe("None of the cameras there answered. Check the Home Assistant connection and ask again.");
    expect(out.answered).toEqual([]);
  });
  test("at most eight cameras are asked, and the answer says so", async () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ id: `camera.c${index}`, name: `C${index}` }));
    const asked: string[] = [];
    const out = await lookAcross({ cameras: many, take: async (id) => { asked.push(id); return { ok: true as const, bytes: JPEG, mediaType: "image/jpeg" }; }, describe: async () => "Clear." });
    expect(asked).toHaveLength(8);
    expect(out.text.endsWith("I looked through the first 8 of 10 cameras.")).toBe(true);
  });
  test("a throwing camera or describer never throws out of the look", async () => {
    const out = await lookAcross({ cameras: four.slice(0, 2), take: async (id) => { if (id === "camera.street") throw new Error("boom"); return { ok: true as const, bytes: JPEG, mediaType: "image/jpeg" }; }, describe: async () => { throw new Error("bang"); } });
    expect(out.answered).toEqual([]);
    expect(out.silent).toEqual(["camera.street", "camera.gate"]);
  });
});
