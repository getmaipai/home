import { describe, expect, test } from "bun:test";
import { buildOutboundQuery, type Evidence } from "@/lib/perception/outboundWords";

const e = (kind: Evidence["kind"], text: string, extra: Partial<Evidence> = {}): Evidence => ({ kind, text, ...extra });

describe("one builder for every outside query (rule I5)", () => {
  test("words about things go out", () => {
    expect(buildOutboundQuery([e("brand", "Nova"), e("object", "game console"), e("screen_text", "Season 2", { screen: "media" })])).toBe("Nova game console Season 2");
  });
  test("a description of a person never goes out", () => {
    const q = buildOutboundQuery([e("object", "film poster"), e("person", "tall man with a grey beard")]);
    expect(q).toBe("film poster");
  });
  test("text from a private or unsorted screen never goes out", () => {
    for (const screen of ["private", "unsure", undefined] as const) {
      expect(buildOutboundQuery([e("screen_text", "Your bank balance", screen ? { screen } : {})])).toBeNull();
    }
    expect(buildOutboundQuery([e("object", "laptop", { screen: "private" })])).toBeNull();
  });
  test("contact details, account numbers and links are removed from words", () => {
    const q = buildOutboundQuery([e("printed_text", "call 555-010-4477 or nova@example.com at https://example.com/x card 4111 1111 1111 1111 Bramble Coffee")]);
    expect(q).toBe("call or at card Bramble Coffee");
  });
  test("nothing to say returns null, long input is cut at 200 characters on a word, repeats drop", () => {
    expect(buildOutboundQuery([])).toBeNull();
    expect(buildOutboundQuery([e("object", "lamp"), e("object", "lamp")])).toBe("lamp");
    const long = buildOutboundQuery([e("printed_text", "word ".repeat(100))])!;
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith("word")).toBe(true);
  });
  test("a picture or bytes cannot be passed as evidence", () => {
    expect(() => buildOutboundQuery([{ kind: "object", text: new Uint8Array(4) as unknown as string }])).toThrow();
  });
  test("a year in a title stays", () => {
    expect(buildOutboundQuery([e("title", "Nova Harbor 2049")])).toBe("Nova Harbor 2049");
  });
});
