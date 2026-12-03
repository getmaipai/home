import { describe, expect, test } from "bun:test";
import { acceptDefault, BriefPrefs, clearPrefs, defaultPrefs, effectivePrefs, readPrefs, recordOverride, toDefaultPrefs } from "./prefs";

describe("brief preferences", () => {
  test("defaults are complete and strict", () => {
    expect(defaultPrefs()).toEqual({ richness: "normal", useMyWordsExactly: false, look: null, pace: null, neverMusic: false, place: null, cast: [], overrides: {} });
    expect(BriefPrefs.safeParse({ ...defaultPrefs(), unexpected: true }).success).toBe(false);
  });
  test("offers a repeated override once without learning it", () => {
    let p = defaultPrefs();
    const offers = [];
    for (let i = 0; i < 5; i++) { const result = recordOverride(p, "look", "film grain"); p = result.prefs; offers.push(result.offer); }
    expect(offers).toEqual([null, null, { key: "look", value: "film grain" }, null, null]);
    expect(p.look).toBeNull();
  });
  test("tracks values separately and accepts only valid explicit defaults", () => {
    let p = defaultPrefs();
    p = recordOverride(p, "look", "film grain").prefs;
    p = recordOverride(p, "look", "film grain").prefs;
    expect(recordOverride(p, "look", "watercolor").offer).toBeNull();
    expect(acceptDefault(p, "look", "film grain", "adult").look).toBe("film grain");
    expect(toDefaultPrefs(acceptDefault(p, "look", "film grain", "adult"))).toMatchObject({ look: "film grain" });
    expect(acceptDefault(p, "useMyWordsExactly", "true", "adult").useMyWordsExactly).toBe(true);
    expect(acceptDefault(p, "richness", "loud", "adult")).toEqual(p);
  });
  test("clear resets counts and permits a later offer", () => {
    let p = defaultPrefs();
    for (let i = 0; i < 3; i++) p = recordOverride(p, "look", "film grain").prefs;
    expect(clearPrefs()).toEqual(defaultPrefs());
    p = clearPrefs();
    const first = recordOverride(p, "look", "film grain");
    const second = recordOverride(first.prefs, "look", "film grain");
    expect(second.offer).toBeNull();
    const third = recordOverride(second.prefs, "look", "film grain");
    expect(third.offer).toEqual({ key: "look", value: "film grain" });
  });
  test("child defaults retain their lane floor", () => {
    const p = { ...defaultPrefs(), look: "film grain", richness: "light" as const };
    expect(acceptDefault(p, "look", "film grain", "child")).toEqual(p);
    expect(effectivePrefs(p, "child")).toMatchObject({ look: null, richness: "normal" });
    expect(effectivePrefs(p, "teen")).toMatchObject({ look: "film grain", richness: "light" });
  });
  test("reads empty, malformed, and partial stored values safely", () => {
    expect(readPrefs("")).toEqual(defaultPrefs());
    expect(readPrefs("{not json")).toEqual(defaultPrefs());
    expect(readPrefs('{"look":"noir"}')).toMatchObject({ ...defaultPrefs(), look: "noir" });
  });
});
