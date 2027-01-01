import { describe, expect, test } from "bun:test";
import { canControl, fromRoom, givenCount, levelOf, roomCanBeChosen, withLevel, type Room } from "@/apps/settings/robotHouseLists";

const kitchen: Room = { id: "kitchen", name: "Kitchen", entities: [{ id: "light.ceiling", name: "Ceiling light", kind: "light", sensitive: null }, { id: "lock.back", name: "Back door", kind: "lock", sensitive: "lock" }] };
const frigate: Room = { id: "frigate", name: "Frigate cameras", entities: [{ id: "frigate.driveway_gate", name: "Driveway gate", kind: "camera", sensitive: "camera" }] };

describe("a robot's smart home lists as choices", () => {
  test("reads the stored text, and control wins over see", () => {
    expect(levelOf("area:kitchen", "entity:light.porch", "area:kitchen")).toBe("see");
    expect(levelOf("entity:light.porch", "entity:light.porch", "entity:light.porch")).toBe("control");
    expect(levelOf("", undefined, "area:kitchen")).toBe("none");
  });
  test("setting a choice moves the entry between the lists and keeps entries it does not know", () => {
    expect(withLevel("", "", "area:kitchen", "control")).toEqual({ see: "", control: "area:kitchen" });
    expect(withLevel("cabin/area:den", "area:kitchen", "area:kitchen", "see")).toEqual({ see: "cabin/area:den, area:kitchen", control: "" });
    expect(withLevel("entity:frigate.driveway_gate", "area:kitchen", "entity:frigate.driveway_gate", "none")).toEqual({ see: "", control: "area:kitchen" });
  });
  test("a room gives its ordinary items and never a lock or camera; Other and Frigate are not rooms to choose", () => {
    expect(fromRoom("", "area:kitchen", kitchen, kitchen.entities[0]!)).toBe("control");
    expect(fromRoom("", "area:kitchen", kitchen, kitchen.entities[1]!)).toBe("none");
    expect([roomCanBeChosen(kitchen), roomCanBeChosen(frigate), roomCanBeChosen({ ...kitchen, id: "other" })]).toEqual([true, false, false]);
  });
  test("a camera can only be seen, and the count covers both lists once", () => {
    expect([canControl(frigate.entities[0]!), canControl(kitchen.entities[0]!)]).toEqual([false, true]);
    expect(givenCount("area:kitchen, entity:frigate.driveway_gate", "area:kitchen")).toBe(2);
  });
});
