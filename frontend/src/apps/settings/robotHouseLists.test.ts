import { describe, expect, test } from "bun:test";
import { allLevel, canControl, fromRoom, givenCount, levelOf, roomCanBeChosen, roomLevel, roomSeeOnly, withAllLevel, withLevel, withRoomLevel, type Room } from "@/apps/settings/robotHouseLists";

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

describe("one choice for a room or the whole house", () => {
  const den: Room = { id: "den", name: "Den", entities: [{ id: "switch.a", name: "Switch", kind: "switch", sensitive: null }, { id: "camera.den", name: "Den cam", kind: "camera", sensitive: "camera" }, { id: "lock.den", name: "Den door", kind: "lock", sensitive: "lock" }] };
  const other: Room = { id: "other", name: "Other", entities: [{ id: "switch.b", name: "Switch", kind: "switch", sensitive: null }] };
  test("a room choice covers ordinary devices, lets cameras be seen, and never a lock", () => {
    expect(withRoomLevel("", "", den, "control")).toEqual({ see: "entity:camera.den", control: "area:den" });
    expect(roomLevel("entity:camera.den", "area:den", den)).toBe("control");
    expect(withRoomLevel("entity:camera.den", "area:den, entity:lock.den", den, "none")).toEqual({ see: "", control: "entity:lock.den" });
    expect(withRoomLevel("", "entity:switch.a", den, "see")).toEqual({ see: "area:den, entity:camera.den", control: "" });
  });
  test("Other and Frigate have no area, so each item is listed; Frigate can only be seen", () => {
    expect(withRoomLevel("", "", other, "control")).toEqual({ see: "", control: "entity:switch.b" });
    expect(withRoomLevel("", "", frigate, "control")).toEqual({ see: "entity:frigate.driveway_gate", control: "" });
    expect([roomSeeOnly(frigate), roomSeeOnly(other), roomSeeOnly(den)]).toEqual([true, false, false]);
    expect(roomLevel("entity:frigate.driveway_gate", "", frigate)).toBe("see");
  });
  test("the whole house in one choice, and a partly chosen house reads as mixed", () => {
    const all = withAllLevel("", "", [den, other, frigate], "see");
    expect(all).toEqual({ see: "area:den, entity:camera.den, entity:switch.b, entity:frigate.driveway_gate", control: "" });
    expect(allLevel(all.see, all.control, [den, other, frigate])).toBe("see");
    expect(allLevel("", "", [den, other, frigate])).toBe("none");
    expect(allLevel("", "area:den", [den, other, frigate])).toBe("mixed");
    expect(roomLevel("", "entity:switch.a", den)).toBe("mixed");
    expect(withAllLevel(all.see, "entity:lock.den", [den, other, frigate], "none")).toEqual({ see: "", control: "entity:lock.den" });
  });
});
