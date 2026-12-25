import { beforeEach, describe, expect, test } from "bun:test";
import { __resetGreetingLinesForTests, greetingLine, SEEN_RECENTLY_MS } from "@/lib/perception/greetingLine";

beforeEach(() => __resetGreetingLinesForTests());
const away = (n: number, name: string | null = "Nova", locale = "en") => greetingLine({ personId: "p1", name, locale, variant: n });

describe("greetingLine", () => {
  test("every spoken line is short, plain and never a time-of-day formula", () => {
    for (const locale of ["en", "es", "fr"]) for (let v = 0; v < 12; v++) for (const name of ["Nova", null]) for (const awayMs of [undefined, 60_000, 10 * 3600_000]) {
      const s = greetingLine({ personId: `p${v}`, name, locale, awayMs, variant: v });
      if (s === null) continue;
      expect(s.length).toBeLessThan(40);
      expect(s).not.toMatch(/good (morning|afternoon|evening)|buen[oa]s (días|tardes|noches)/i);
      expect(s.includes("Nova")).toBe(name !== null);
    }
  });
  test("the same person never hears the same line twice running", () => {
    for (let v = 0; v < 8; v++) expect(away(v)).not.toBe(away(v));
  });
  test("someone seen a short while ago gets a shorter line or only a look and a nod", () => {
    const recent = (v: number) => greetingLine({ personId: "p2", name: null, locale: "en", awayMs: SEEN_RECENTLY_MS - 1, variant: v });
    expect(recent(0)).toBeNull();
    expect(recent(1)).not.toBeNull();
    expect(recent(1)!.length).toBeLessThan(15);
  });
  test("someone away a long while always gets words", () => {
    for (let v = 0; v < 10; v++) expect(greetingLine({ personId: "p3", name: null, locale: "en", awayMs: SEEN_RECENTLY_MS + 1, variant: v })).not.toBeNull();
  });
  test("Spanish differs from English and unknown locales read English", () => {
    expect(away(1, null, "es")).not.toBe(away(1, null, "en"));
    expect(greetingLine({ personId: "p4", name: null, locale: "fr", variant: 1 })).toBe(greetingLine({ personId: "p5", name: null, locale: "en", variant: 1 }));
  });
});
