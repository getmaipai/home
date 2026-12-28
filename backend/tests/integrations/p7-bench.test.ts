// INTEG-P7 (design section 5, rule 13): the eight household questions have rows in the integrations tool bench dataset.
// This checks the rows exist with the expected tool and action; it calls no model.
import { describe, expect, test } from "bun:test";
import dataset from "../../scripts/bench/datasets/integrations-tools.json";
import { HOUSEHOLD_OFFERS } from "@/lib/household/offers";

type Row = { id: string; utterance: string; tool: string; action: string; split: string; actionAlt?: string[] };
const EXPECTED: Array<[string, string, string[]]> = [
  ["who's at the front door", "camera_events", ["who"]],
  ["delivery", "camera_events", ["search", "events"]],
  ["overnight", "camera_events", ["summary"]],
  ["garage open", "house", ["find"]],
  ["back door", "house", ["history"]],
  ["plex", "media", ["now_playing", "recently_added"]],
  ["how full", "storage", ["volumes"]],
  ["drive failing", "storage", ["disks"]],
  // FAMILY-CAL-01 slice 2.
  ["everyone free", "calendar", ["family_free"]],
];

describe("integrations bench rows (P7)", () => {
  test("eight questions route", () => {
    const rows = dataset.rows as Row[];
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    for (const [needle, tool, actions] of EXPECTED) {
      const hit = rows.filter((row) => row.utterance.toLowerCase().includes(needle));
      expect(hit.length).toBeGreaterThanOrEqual(1);
      for (const row of hit) { expect(row.tool).toBe(tool); expect([row.action, ...(row.actionAlt ?? [])].some((a) => actions.includes(a))).toBe(true); }
    }
    expect(rows.every((row) => row.split === "dev" || row.split === "heldout")).toBe(true);
    expect(rows.some((row) => row.split === "heldout")).toBe(true);
    expect(rows.some((row) => /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(row.utterance))).toBe(false);
    expect(HOUSEHOLD_OFFERS.map((offer) => offer.id)).toContain("storage");
    expect(HOUSEHOLD_OFFERS.find((offer) => offer.id === "storage")?.benchRow).toBe("storage-tool");
  });
});
