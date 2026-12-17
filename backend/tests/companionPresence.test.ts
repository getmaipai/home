import { describe, expect, test } from "bun:test";
import { personaFromManifest, resolvePersona } from "@/lib/persona";
import { companionPresenceFor, presenceOf } from "@/lib/perception/companionPresence";

const manifest = (presence?: unknown) => ({ kind: "companion", companion: { display_name: "Nova", formality: "casual", complexity: "simple", engagement: "medium", filler_density: "low", ...(presence ? { presence } : {}) } }) as never;

describe("a companion's presence (PERCEPT-31)", () => {
  test("no block gives Company, normal, rare, readily", () => {
    const persona = personaFromManifest("nova", manifest(), true)!;
    expect(presenceOf(persona, "robot")).toEqual({ attention: { mode: "company", pace: "normal" }, remarks: "rare", helps: "readily", interests: [] });
  });
  test("two companions on one robot give two profiles with the same fields and nothing that widens a permission", () => {
    const calm = personaFromManifest("a", manifest({ attention: { mode: "watch", pace: "calm" }, remarks: "none", helps: "quietly" }), true)!;
    const lively = personaFromManifest("b", manifest({ attention: { mode: "company", pace: "lively" }, remarks: "some", helps: "readily", interests: ["dinosaurs"] }), true)!;
    const one = presenceOf(calm, "robot"), two = presenceOf(lively, "robot");
    expect(one).not.toEqual(two);
    expect(Object.keys(one).sort()).toEqual(Object.keys(two).sort());
    expect(Object.keys(one).sort()).toEqual(["attention", "helps", "interests", "remarks"]);
    expect(two.interests).toEqual(["dinosaurs"]);
  });
  test("chat has no camera: the block gives only how to talk about a picture, never an attention mode", () => {
    const persona = personaFromManifest("b", manifest({ attention: { mode: "watch", pace: "lively" }, remarks: "some", helps: "readily", interests: ["birds"] }), true)!;
    expect(presenceOf(persona, "chat")).toEqual({ interests: ["birds"], remarks: "some", helps: "readily" });
  });
  test("by id, an unknown companion falls back to the default persona's profile", () => {
    expect(companionPresenceFor("no-such-companion", "robot")).toEqual(presenceOf(resolvePersona("no-such-companion"), "robot"));
  });
});
