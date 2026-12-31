// CODE-NOTIFY-02 (review): the two lock-screen choices are the person's own. An admin or owner can neither set nor read another adult's,
// and a teen or child never sees or holds them (the closed-app push is adults only).
import { beforeEach, describe, expect, test } from "bun:test";
import { getRegistry } from "@/lib/settingsRegistry";
import { listValues, setValue } from "@/lib/settings";
import { person } from "./codingRig";
import { resetDb } from "./reset-db";

const KEYS = ["coding.person.closed_push", "coding.person.closed_push_names"] as const;
beforeEach(resetDb);

describe("the closed-app coding keys", () => {
  test("they are declared like the terminal key: adults set their own, a minor's is held by a guardian", () => {
    for (const key of KEYS) {
      const def = getRegistry().find((k) => k.key === key)! as { control?: Record<string, string>; scope: string };
      expect(def.scope).toBe("person");
      expect(def.control).toEqual({ child: "guardian", teen: "guardian", adult: "self" });
    }
  });
  test("an adult sets and reads their own", () => {
    const adult = person("adult");
    expect(setValue(adult, `person:${adult.id}`, KEYS[1], true).ok).toBe(true);
    const row = listValues(adult, `person:${adult.id}`);
    expect(row.ok && row.value.find((r) => r.key === KEYS[1])?.value).toBe(true);
  });
  test("an admin and an owner cannot set or read another adult's choice", () => {
    const adult = person("adult");
    for (const role of ["admin", "owner"] as const) {
      const boss = person(role);
      for (const key of KEYS) expect(setValue(boss, `person:${adult.id}`, key, key === KEYS[1]).ok, `${role} sets ${key}`).toBe(false);
      const read = listValues(boss, `person:${adult.id}`);
      expect(read.ok && read.value.some((r) => (KEYS as readonly string[]).includes(r.key))).not.toBe(true);
    }
  });
  test("a teen and a child neither see nor hold the keys", () => {
    for (const role of ["teen", "child"] as const) {
      const minor = person(role);
      for (const key of KEYS) expect(setValue(minor, `person:${minor.id}`, key, true).ok, `${role} sets ${key}`).toBe(false);
      const own = listValues(minor, `person:${minor.id}`);
      expect(own.ok && own.value.some((r) => (KEYS as readonly string[]).includes(r.key))).not.toBe(true);
      const owner = person("owner");
      const seen = listValues(owner, `person:${minor.id}`);
      expect(seen.ok && seen.value.some((r) => (KEYS as readonly string[]).includes(r.key))).not.toBe(true);
    }
  });
});
