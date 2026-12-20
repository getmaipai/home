import { describe, expect, test } from "bun:test";
import { greetingLine } from "@/lib/perception/greetingLine";

const parts = ["morning", "afternoon", "evening", "night"] as const;

describe("greetingLine", () => {
  test("every output is a short plain sentence ending in a period", () => {
    for (const locale of ["en", "es", "fr"]) for (const dayPart of parts) for (let variant = 0; variant < 8; variant++) {
      for (const name of ["Nova", null]) {
        const s = greetingLine({ name, dayPart, locale, variant });
        expect(s.endsWith(".")).toBe(true);
        expect(s.length).toBeLessThan(60);
        expect(s.includes("?")).toBe(false);
        expect(s.includes("Nova")).toBe(name !== null);
      }
    }
  });
  test("the variant wraps modulo 4 and four variants differ", () => {
    const a = (v: number) => greetingLine({ name: "Nova", dayPart: "morning", locale: "en", variant: v });
    expect(a(5)).toBe(a(1));
    expect(new Set([0, 1, 2, 3].map(a)).size).toBe(4);
  });
  test("unknown locale falls back to English", () => {
    expect(greetingLine({ name: "Nova", dayPart: "evening", locale: "fr", variant: 2 }))
      .toBe(greetingLine({ name: "Nova", dayPart: "evening", locale: "en", variant: 2 }));
  });
  test("Spanish differs from English", () => {
    expect(greetingLine({ name: null, dayPart: "morning", locale: "es", variant: 0 }))
      .not.toBe(greetingLine({ name: null, dayPart: "morning", locale: "en", variant: 0 }));
  });
});

test("a regional Spanish locale such as es-MX uses the Spanish lines", () => {
  expect(greetingLine({ name: null, dayPart: "morning", locale: "es-MX", variant: 0 }))
    .toBe(greetingLine({ name: null, dayPart: "morning", locale: "es", variant: 0 }));
});
