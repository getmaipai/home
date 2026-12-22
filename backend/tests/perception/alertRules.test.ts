import { describe, expect, test } from "bun:test";
import { evaluate } from "@/lib/perception/alertRules";
import fixture from "../../../../commons-tags/spec-spec-v0.1.593/spec/fixtures/camera-alert-rule.delivery.example.json";
import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";

const rule = fixture as any;
const result = { people: [], vehicles: [], packages: [{ state: "left" }], carriers: [{ brand: "amazon" }], objects: [], narration: "An Amazon driver is at the front door with a package.", confidence: .9 } as unknown as RecognitionResult;
const ctx = { localTime: { day: 2, hhmm: "12:00" }, homeMode: "home" as const, cameraZones: ["porch"], eventId: "event-1", camera: "source-front-door" };

describe("camera alert rules", () => {
  test.each([
    ["camera match", {}, true], ["camera miss", { camera: "source-other" }, false],
    ["zone match", {}, true], ["zone miss", { cameraZones: ["garage"] }, false],
    ["window inside", {}, true], ["window outside", { localTime: { day: 2, hhmm: "23:00" } }, false],
    ["window past midnight", { localTime: { day: 2, hhmm: "01:00" } }, false],
    ["home mode mismatch", { homeMode: "away" }, true], ["confidence", {}, true],
  ])("%s", (_name, overrides, expected) => expect(evaluate(rule, result, {}, Date.now(), { ...ctx, ...overrides } as typeof ctx).send).toBe(expected));
  test("disabled rule, empty narration, all match kinds, cooldown scopes and I19 channel filtering", () => {
    expect(evaluate({ ...rule, enabled: false }, result, {}, Date.now(), ctx).send).toBe(false);
    expect(evaluate(rule, { ...result, narration: "" }, {}, Date.now(), ctx).send).toBe(false);
    for (const kind of ["person", "known_person", "unknown_person", "vehicle", "known_plate", "unknown_plate", "package_left", "package_taken", "carrier", "animal"]) {
      expect(evaluate({ ...rule, match: { kind, carriers: [], plates: [] } }, result, {}, Date.now(), ctx)).toHaveProperty("reason");
    }
    const personResult = { ...result, people: [{ known: { id: "p", name: "Jesse" } }], narration: "Jesse is at the front door." } as any;
    expect(evaluate({ ...rule, channels: ["telegram"] }, personResult, {}, Date.now(), ctx).reason).toMatch(/in-app|robot/i);
    for (const scope of ["camera", "rule", "object"]) expect(evaluate({ ...rule, cooldown: { seconds: 60, scope } }, result, { [scope === "camera" ? ctx.camera : scope === "rule" ? rule.id : ctx.eventId]: Date.now() }, Date.now(), ctx).send).toBe(false);
  });
});
