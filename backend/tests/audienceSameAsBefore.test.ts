// The goal label, work status and chat level checks moved to the audience helpers; each helper allows exactly who the old comparison allowed.
import { describe, expect, test } from "bun:test";
import { isAdultBand, isGuestRole, isMinorBand } from "@/lib/audience";

describe("audience helpers answer as the comparisons they replaced", () => {
  test("goal label: the minor line is added for child and teen only", () => {
    for (const band of ["child", "teen", "adult"] as const) expect(isMinorBand(band)).toBe(band === "child" || band === "teen");
  });
  test("work steps: only a guest gets nothing", () => {
    for (const role of ["owner", "admin", "adult", "teen", "child", "guest"]) expect(isGuestRole(role)).toBe(role === "guest");
  });
  test("chat level: only the adult band sends it, and a missing band does not", () => {
    for (const band of ["child", "teen", "adult", "", null, undefined]) expect(isAdultBand(band)).toBe(band === "adult");
  });
});
