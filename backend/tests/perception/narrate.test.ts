import { expect, test } from "bun:test";
import { narrate } from "@/lib/perception/narrate";
import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";

const base = (): RecognitionResult => ({ source_id: "source-front-door", at: new Date().toISOString(), objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: 0, tiers: [], withheld: [] });
const run = (edit: (r: RecognitionResult) => void, place: string | null = "front_door") => { const r = base(); edit(r); return narrate(r, place); };

test("narrates each template", () => {
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: "amazon", known: null, seen_before: false }); r.packages.push({ box: [0,0,1,1], score: .7, state: "carried" }); })).toEqual({ line: "An Amazon driver is at the front door with a package.", confidence: .7 });
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: "ups", known: null, seen_before: false }); })).toEqual({ line: "A UPS driver is at the front door.", confidence: .8 });
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: null, known: { person_id: "p1", name: "Ari" }, seen_before: false }); })).toEqual({ line: "Ari is at the front door.", confidence: .8 });
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: null, known: { person_id: "p1", name: "Ari" }, seen_before: false }, { box: [0,0,1,1], score: .7, uniform: null, known: { person_id: "p2", name: "Bea" }, seen_before: false }); })).toEqual({ line: "Ari and Bea are at the front door.", confidence: .7 });
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: null, known: null, seen_before: false }); r.packages.push({ box: [0,0,1,1], score: .7, state: "carried" }); })).toEqual({ line: "Someone is at the front door with a package.", confidence: .7 });
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: .8, uniform: null, known: null, seen_before: false }); })).toEqual({ line: "Someone is at the front door.", confidence: .8 });
  expect(run(r => { r.vehicles.push({ type: "car", score: .8, carrier: null, plate: { text: "ABC1234", score: .7, known: "Sage's car" } }); })).toEqual({ line: "Sage's car is in the front door.", confidence: .7 });
  expect(run(r => { r.vehicles.push({ type: "van", score: .8, carrier: "ups", plate: null }); })).toEqual({ line: "A UPS van is in the front door.", confidence: .8 });
  expect(run(r => { r.vehicles.push({ type: "other", score: .8, carrier: null, plate: null }); })).toEqual({ line: "A vehicle is in the front door.", confidence: .8 });
  expect(run(r => { r.packages.push({ box: [0,0,1,1], score: .7, state: "left" }); })).toEqual({ line: "A package was left at the front door.", confidence: .7 });
});

test("carrier articles, unknown carrier names, null place, and empty result", () => {
  for (const [id, article] of [["amazon", "An Amazon"], ["ups", "A UPS"], ["fedex", "A FedEx"], ["usps", "A USPS"], ["dhl", "A DHL"]]) {
    const out = run(r => { r.people.push({ box: [0,0,1,1], score: 1, uniform: id!, known: null, seen_before: false }); }, null);
    expect(out.line).toBe(`${article} driver is here.`);
  }
  expect(run(r => { r.people.push({ box: [0,0,1,1], score: 1, uniform: "acme_parcel", known: null, seen_before: false }); }, null).line).toBe("An Acme Parcel driver is here.");
  expect(narrate(base(), null)).toEqual({ line: "", confidence: 0 });
});
