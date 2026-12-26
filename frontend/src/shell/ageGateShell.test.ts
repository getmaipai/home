import { describe, expect, test } from "bun:test";
import { isAdultBand, isAdultRole, isChildBand, isChildRole, isGuestRole } from "@/lib/audience";
import { isOwnerOrAdminRole } from "@/lib/api";

// Pins what each kind of person gets from the shell's age and role checks.
type P = { role: string; age_band?: string; ageBand?: string };
const kinds: Record<string, P> = {
  child: { role: "child", age_band: "child" },
  teen: { role: "teen", age_band: "teen" },
  adult: { role: "adult", age_band: "adult" },
  guest: { role: "guest", age_band: "child" },
  owner: { role: "owner", age_band: "adult" },
  admin: { role: "admin", age_band: "adult" },
  unknown: { role: "mystery" },
  adultRoleNoBand: { role: "adult" },
  bandOnlyCamel: { role: "mystery", ageBand: "adult" },
};
const rules = {
  adultBand: (p: P) => isAdultBand(p.age_band),
  notAdultBand: (p: P) => !isAdultBand(p.age_band),
  childBand: (p: P) => isChildBand(p.age_band),
  notGuest: (p: P) => !isGuestRole(p.role),
  notChildRole: (p: P) => !isChildRole(p.role),
  cardsAdult: (p: P) => isAdultBand(p.age_band) || isAdultBand(p.ageBand) || isAdultRole(p.role),
  mayWrite: (p: P) => isOwnerOrAdminRole(p.role) || isAdultRole(p.role),
  browserHidden: (p: P) => !(isOwnerOrAdminRole(p.role) || isAdultRole(p.role)),
};
const expected: Record<keyof typeof rules, Record<string, boolean>> = {
  adultBand: { child: false, teen: false, adult: true, guest: false, owner: true, admin: true, unknown: false, adultRoleNoBand: false, bandOnlyCamel: false },
  notAdultBand: { child: true, teen: true, adult: false, guest: true, owner: false, admin: false, unknown: true, adultRoleNoBand: true, bandOnlyCamel: true },
  childBand: { child: true, teen: false, adult: false, guest: true, owner: false, admin: false, unknown: false, adultRoleNoBand: false, bandOnlyCamel: false },
  notGuest: { child: true, teen: true, adult: true, guest: false, owner: true, admin: true, unknown: true, adultRoleNoBand: true, bandOnlyCamel: true },
  notChildRole: { child: false, teen: true, adult: true, guest: true, owner: true, admin: true, unknown: true, adultRoleNoBand: true, bandOnlyCamel: true },
  cardsAdult: { child: false, teen: false, adult: true, guest: false, owner: true, admin: true, unknown: false, adultRoleNoBand: true, bandOnlyCamel: true },
  mayWrite: { child: false, teen: false, adult: true, guest: false, owner: true, admin: true, unknown: false, adultRoleNoBand: true, bandOnlyCamel: false },
  browserHidden: { child: true, teen: true, adult: false, guest: true, owner: false, admin: false, unknown: true, adultRoleNoBand: false, bandOnlyCamel: true },
};

describe("shell age and role checks", () => {
  for (const name of Object.keys(rules) as (keyof typeof rules)[]) {
    test(name, () => {
      for (const [kind, person] of Object.entries(kinds)) expect([kind, rules[name](person)]).toEqual([kind, expected[name][kind] as boolean]);
    });
  }
});
