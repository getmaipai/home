import { describe, expect, test } from "bun:test";
import { EXTRACTION_SCHEMA, buildExtractionPrompt } from "@/lib/memoryJudge";

// Judge evaluation 2026-12-02: the prompt asked for "offer_withheld" but the schema did not list it, so the grammar could not produce it.
describe("memory extraction schema", () => {
  const item = (EXTRACTION_SCHEMA.schema.properties.facts as unknown as { items: { properties: Record<string, unknown>; required: string[] } }).items;

  test("lists every flag the prompt asks the judge to set", () => {
    const prompt = buildExtractionPrompt("Quill", "2026-12-01T10:00:00-05:00");
    for (const flag of ["offer_withheld", "sensitive"]) {
      expect(prompt).toContain(flag);
      expect(Object.keys(item.properties)).toContain(flag);
    }
  });

  test("requires both flags so a sensitive fact is never left unmarked by omission", () => {
    expect(item.required).toContain("offer_withheld");
    expect(item.required).toContain("sensitive");
  });
});
