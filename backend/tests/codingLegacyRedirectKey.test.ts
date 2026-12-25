// CODE-08 step 7 (C21): coding.legacy_redirect has three values (redirect, moved_page, off). A stored boolean from the older key reads as
// true -> redirect and false -> off; anything else reads as redirect. Only an owner or admin writes it, and a bad value is refused.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { listValues, setValue } from "@/lib/settings";
import { CODING_LEGACY_REDIRECT_KEY, normalizeCodeRedirect } from "@/settings/codingRedirectKeys";
import { resetDb } from "./reset-db";
import { person } from "./codingRig";

beforeEach(() => resetDb());

const readFor = (actor: Parameters<typeof listValues>[0]) => {
  const result = listValues(actor, "household");
  return result.ok ? result.value.find((row) => row.key === CODING_LEGACY_REDIRECT_KEY)?.value : "no list";
};
const storeRaw = (text: string) => db.insert(settingsValues).values({ scope: "household", key: CODING_LEGACY_REDIRECT_KEY, value: text, hlc: "0000000000000-0000-test", source: "user", updatedAt: new Date().toISOString() }).run();

describe("coding.legacy_redirect has four values", () => {
  test("it is a household select with redirect as the default", () => {
    const key = getRegistryKey(CODING_LEGACY_REDIRECT_KEY);
    expect(key).toMatchObject({ scope: "household", selector: "select", default: "redirect", level: "advanced" });
    expect(key?.range?.options).toEqual(["redirect", "moved_page", "filtered_view", "off"]);
  });
  test("the mapping: true is redirect, false is off, a value is itself, anything else is redirect", () => {
    expect(normalizeCodeRedirect(true)).toBe("redirect");
    expect(normalizeCodeRedirect(false)).toBe("off");
    for (const v of ["redirect", "moved_page", "filtered_view", "off"] as const) expect(normalizeCodeRedirect(v)).toBe(v);
    for (const v of [undefined, null, "", "on", "Off", 1, 0, {}, []]) expect(normalizeCodeRedirect(v)).toBe("redirect");
  });
  test("a stored boolean is served as its value, unknown stored text as redirect, nothing stored as the default", () => {
    const admin = person("owner");
    expect(readFor(admin)).toBe("redirect");
    storeRaw("false"); expect(readFor(admin)).toBe("off");
    db.delete(settingsValues).run(); storeRaw("true"); expect(readFor(admin)).toBe("redirect");
    db.delete(settingsValues).run(); storeRaw("\"banana\""); expect(readFor(admin)).toBe("redirect");
    db.delete(settingsValues).run(); storeRaw("\"moved_page\""); expect(readFor(admin)).toBe("moved_page");
    db.delete(settingsValues).run(); storeRaw("\"filtered_view\""); expect(readFor(admin)).toBe("filtered_view");
  });
  test("an owner writes each value; a boolean or an unknown value is refused", () => {
    const admin = person("owner");
    for (const v of ["moved_page", "filtered_view", "off", "redirect"]) { expect(setValue(admin, "household", CODING_LEGACY_REDIRECT_KEY, v).ok).toBe(true); expect(readFor(admin)).toBe(v); }
    for (const bad of [true, false, "on", "", 3, null]) expect(setValue(admin, "household", CODING_LEGACY_REDIRECT_KEY, bad).ok).toBe(false);
    expect(readFor(admin)).toBe("redirect");
  });
  test("a teen, a child and a plain adult cannot write it", () => {
    for (const role of ["adult", "teen", "child"] as const) expect(setValue(person(role), "household", CODING_LEGACY_REDIRECT_KEY, "off").ok).toBe(false);
  });
});
