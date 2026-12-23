import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SUPPORTED_LOCALES } from "../supportedLocales";
import { measureCatalogs, poWordingFindings, poWordingProblems, type PoWordingBaseline } from "./poWordingLints";

const entry = (id: string, str: string) => `#: x.tsx:1\nmsgid ${JSON.stringify(id)}\nmsgstr ${JSON.stringify(str)}\n`;
const baseline = JSON.parse(readFileSync(new URL("./po-wording-baseline.json", import.meta.url), "utf8")) as PoWordingBaseline;

test("an em dash or a filler word in a msgid or msgstr is found", () => {
  const po = [entry("Fine text", "Texto bom"), entry("Save \u2014 now", ""), entry("Plain", "Uma solução robust"), entry("We leverage it", ""), entry("Seamless", ""), entry("Clean", "Limpo")].join("\n");
  expect(poWordingFindings(po)).toEqual(["Save \u2014 now", "Plain", "We leverage it", "Seamless"]);
});

test("growth fails, a fall without lowering the baseline is stale, a missing locale fails", () => {
  expect(poWordingProblems({ es: 3 }, { es: 2 })[0]).toContain("baseline allows 2");
  expect(poWordingProblems({ es: 1 }, { es: 2 })[0]).toContain("stale baseline");
  expect(poWordingProblems({ es: 2 }, { es: 2 })).toEqual([]);
  expect(poWordingProblems({ de: 0 }, {})[0]).toContain("no pinned baseline");
});

test("every shipped catalog matches its pinned shrink-only wording count", () => {
  expect(poWordingProblems(measureCatalogs([...SUPPORTED_LOCALES]), baseline)).toEqual([]);
});
