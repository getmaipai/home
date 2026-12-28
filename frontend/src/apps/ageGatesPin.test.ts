import { describe, expect, test } from "bun:test";
import { bandOf, isAdultRole, isChildBand, isChildOrGuestRole, isGuestRole, isMinor, type AgeBand } from "@/lib/audience";
import { isOwnerOrAdminRole } from "@/lib/api";
import { pickThinkingIcon } from "@/apps/chat/thinkingTopic";
import { adultRows } from "@/apps/settings/agentAdminApi";

// Pins what each person kind gets from the age checks the apps use, so moving them onto the audience helpers changes nothing.
const ROLES = ["owner", "admin", "adult", "teen", "child", "guest", "unknown"] as const;
const BANDS: (AgeBand | undefined)[] = [undefined, "child", "teen", "adult"];
type P = { role: string; age_band?: AgeBand };
const people: (P | undefined)[] = [undefined, ...ROLES.flatMap((role) => BANDS.map((age_band) => ({ role, age_band })))];

describe("app age gates keep what each kind of person gets", () => {
  test("goals and trackers: everyone but a child or guest role", () => {
    for (const person of people) {
      const old = !!person && person.role !== "child" && person.role !== "guest";
      expect(!!person && !isChildOrGuestRole(person.role)).toBe(old);
    }
    expect(ROLES.filter((role) => !isChildOrGuestRole(role))).toEqual(["owner", "admin", "adult", "teen", "unknown"]);
  });

  test("goal reviews: owner, admin and adult roles write notes", () => {
    for (const person of people) {
      const old = person?.role === "owner" || person?.role === "admin" || person?.role === "adult";
      expect(!!person && (isOwnerOrAdminRole(person.role) || isAdultRole(person.role))).toBe(old);
    }
  });

  test("memory page: only the adult role", () => {
    for (const person of people) if (person) expect(isAdultRole(person.role)).toBe(person.role === "adult");
  });

  test("assistant keys: a guest never holds a notes key", () => {
    for (const person of people) if (person) expect(!isGuestRole(person.role)).toBe(person.role !== "guest");
  });

  test("a person with a known age band: adult, teen and minor match the band", () => {
    for (const person of people) {
      if (!person || person.age_band === undefined) continue;
      expect(!isMinor(person)).toBe(person.age_band === "adult");
      expect(bandOf(person) === "teen").toBe(person.age_band === "teen");
    }
  });

  test("a person whose band is not sent is not an adult (fail closed), as before", () => {
    for (const person of people) {
      if (!person) continue;
      const old = person.age_band === "adult";
      expect(person.age_band !== undefined && !isMinor(person)).toBe(old);
    }
  });

  test("a bare band: adult only for adult, child band for child", () => {
    for (const band of BANDS) {
      expect(!isMinor({ age_band: band, role: "child" })).toBe(band === "adult");
      expect(isChildBand(band)).toBe(band === "child");
    }
  });

  test("thinking icons: health and person icons are withheld from a child or teen, shown for an adult or no band", () => {
    for (const band of BANDS) {
      for (const turns of [["my doctor appointment"], ["call my friend"]]) {
        const shown = pickThinkingIcon({ turns, safetyFlagged: false, band, viewerIsOwner: true });
        expect(shown === null).toBe(band === "child" || band === "teen");
      }
      expect(pickThinkingIcon({ turns: ["the weather"], band, viewerIsOwner: true })).toBe("weather");
    }
  });

  test("admin overview: only owner, admin and adult roles are listed; teen, child, guest and unknown are not", () => {
    const roster = ROLES.map((role) => ({ id: `id-${role}`, role }));
    expect(adultRows(roster.map((p) => ({ person_id: p.id, claude_code: true, codex: true })), roster as never).map((entry) => entry.person_id)).toEqual(["id-owner", "id-admin", "id-adult"]);
  });
});
