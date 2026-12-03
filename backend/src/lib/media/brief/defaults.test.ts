import { describe, expect, test } from "bun:test";
import { applyDefaults, attributeDialogue } from "./defaults";
import { emptyBrief, MediaBrief } from "./schema";
import { parseWords } from "./parse";
import { scoreThinness } from "./thinness";

function makeBrief(words: string, lane: "child" | "teen" | "adult" | "general" = "adult", cast: { id: string; name: string }[] = []) {
  const parsed = parseWords({ words, surface: "video", cast });
  const brief = emptyBrief({ surface: "video", words, lane, language: parsed.verbatim.language });
  brief.verbatim = parsed.verbatim;
  brief.sound.speech = parsed.speech;
  brief.subject.count = parsed.count;
  return brief;
}

function context(brief: ReturnType<typeof makeBrief>, extra: Record<string, unknown> = {}) {
  return { thin: scoreThinness({ words: brief.verbatim.words }), ...extra } as Parameters<typeof applyDefaults>[1];
}

describe("applyDefaults", () => {
  test("fills place, camera and sound defaults with provenance", () => {
    const brief = makeBrief("two people arguing in a kitchen");
    const result = applyDefaults(brief, context(brief));
    expect(result.light.source?.value).toContain("window");
    expect(result.sound.ambience?.value).toBe("a low refrigerator hum");
    expect(result.sound.events).toHaveLength(0);
    expect(result.camera.move?.value).toBe("handheld");
    expect(result.camera.framing?.value).toBe("medium close-up");
    expect(result.sound.music).toBe("none");
    for (const entry of result.inferred) expect(entry.value).toBeTruthy();
    expect(result.inferred.some(entry => entry.aspect === "light.source" && entry.value === result.light.source?.value)).toBe(true);
  });

  test("does not infer a place for a dog", () => {
    const brief = makeBrief("a dog");
    const result = applyDefaults(brief, context(brief));
    expect(Object.values(result.light).every(value => value === null)).toBe(true);
    expect(result.sound.ambience).toBeNull();
    expect(result.look.style?.value).toBe("photographic");
  });

  test("ignores quoted places, uses the first place, and accepts unknown place preferences alone", () => {
    const quoted = makeBrief('a dog says "kitchen"');
    expect(applyDefaults(quoted, context(quoted)).setting.place).toBeNull();
    const ordered = makeBrief("a dog on a beach then enters a kitchen");
    expect(applyDefaults(ordered, context(ordered)).setting.place?.value).toBe("beach");
    const preferred = makeBrief("a dog");
    const result = applyDefaults(preferred, context(preferred, { prefs: { place: "Mars" } }));
    expect(result.setting.place).toMatchObject({ value: "Mars", source: "preference" });
    expect(result.light.source).toBeNull();
    expect(result.sound.ambience).toBeNull();
  });

  test("uses exclusions and night facts for street defaults", () => {
    const brief = makeBrief("a quiet street at night, no cars");
    const result = applyDefaults(brief, context(brief));
    expect(result.sound.ambience?.value).toBe("a faint night breeze");
    expect(result.light.source?.value).toBe("a street lamp");
    expect(result.setting.time_of_day?.value).toBe("night");
    expect(result.sound.ambience?.value).not.toMatch(/car/i);
  });

  test("copies chosen cast looks exactly", () => {
    const brief = makeBrief("Iris and Rover", "adult", [{ id: "iris", name: "Iris" }, { id: "rover", name: "Rover" }]);
    const result = applyDefaults(brief, context(brief, { cast: [
      { id: "iris", name: "Iris", age_band: "adult", look: "a woman in her thirties with short black hair and a yellow jacket" },
      { id: "rover", name: "Rover", age_band: "unknown", look: "a brown dog with a white chest" },
    ] }));
    expect(result.subject.people.map(person => person.name)).toEqual(["Iris", "Rover"]);
    expect(result.subject.people[0]?.look).toBe("a woman in her thirties with short black hair and a yellow jacket");
    expect(result.subject.people[1]?.look).toBe("a brown dog with a white chest");
  });

  test("locks chips, is idempotent, and leaves typed style untouched", () => {
    const brief = makeBrief("a lighthouse");
    const ctx = context(brief, { chips: { look: "watercolor", light: "golden hour" }, prefs: { look: "film grain" } });
    const result = applyDefaults(brief, ctx);
    expect(result.look.style).toMatchObject({ value: "watercolor", source: "chip", locked: true });
    expect(result.light.source).toMatchObject({ value: "golden hour", source: "chip", locked: true });
    expect(applyDefaults(result, ctx)).toEqual(result);
    const preferred = applyDefaults(brief, context(brief, { prefs: { look: "film grain" } }));
    expect(preferred.look.style).toMatchObject({ value: "film grain", source: "preference" });
    const typed = makeBrief("a cartoon cat");
    expect(applyDefaults(typed, context(typed)).look.style).toBeNull();
    const chipOnly = applyDefaults(brief, context(brief, { chips: { look: "watercolor" } }));
    expect(applyDefaults(chipOnly, context(brief, { chips: { look: "watercolor" }, prefs: { look: "film grain" } })).look.style?.value).toBe("watercolor");
  });

  test("child lane forces locked cartoon style", () => {
    const brief = makeBrief("a dog", "child");
    expect(applyDefaults(brief, context(brief)).look.style).toMatchObject({ value: "cartoon", source: "default", locked: true });
  });

  test("maps detail library values only into empty fields", () => {
    const brief = makeBrief("a woman in a lighthouse");
    const details = [
      { group: "light", label: "Soft window light", prompt: "soft window light" },
      { group: "air", label: "Mist", prompt: "light mist in the air" },
    ];
    const result = applyDefaults(brief, context(brief, { details }));
    expect(result.light.quality?.value).toBe("soft window light");
    expect(result.setting.weather_air?.value).toBe("light mist in the air");
    const existing = { ...brief, light: { ...brief.light, quality: { value: "typed light", source: "typed" as const, locked: false } } };
    expect(applyDefaults(existing, context(brief, { details })).light.quality?.value).toBe("typed light");
  });

  test("attributes quoted dialogue and preserves quote text", () => {
    const brief = makeBrief('Marlow says, "Not tonight, kid."');
    brief.verbatim.quotes = ["Not tonight, kid."];
    brief.verbatim.names = ["Marlow"];
    const result = attributeDialogue(brief);
    expect(result.dialogue).toEqual([{ speaker: "Marlow", text: "Not tonight, kid.", language: "en", delivery: expect.objectContaining({ value: "naturally", source: "default" }), order: 0 }]);
    expect(attributeDialogue(result)).toEqual(result);
    expect(MediaBrief.safeParse(result).success).toBe(true);
    const spanish = makeBrief('Lucia dice: "No ahora."', "adult");
    spanish.verbatim.quotes = ["No ahora."];
    spanish.verbatim.names = ["Lucia"];
    const spanishResult = attributeDialogue(spanish);
    expect(spanishResult.dialogue[0]).toMatchObject({ speaker: "Lucia", language: "es", order: 0 });
  });
});

test("defaults are pure and return a valid brief", () => {
  const brief = makeBrief("a quiet beach");
  const frozen = Object.freeze(JSON.parse(JSON.stringify(brief)));
  const result = applyDefaults(frozen, context(brief));
  expect(MediaBrief.safeParse(result).success).toBe(true);
  expect(frozen.light.source).toBeNull();
});
