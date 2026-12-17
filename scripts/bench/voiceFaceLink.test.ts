// PERCEPT-50: the wrong link rate is measured only from labelled sightings of two people and a television.
import { expect, test } from "bun:test";
import { measure, type Labelled } from "./voiceFaceLink";

const seen = (voice: string, face: string, owner: string | null, source: Labelled["source"] = "room"): Labelled => ({ voice, speakingFaces: [face], source, owner });
const session = [...Array.from({ length: 16 }, () => seen("v1", "f1", "f1")), ...Array.from({ length: 16 }, () => seen("v2", "f2", "f2")), seen("tv", "f1", null, "media")];

test("too little, one person or no television gives no rate", () => {
  expect(measure(session.slice(0, 5)).problem).toBeTruthy();
  expect(measure(session.filter((row) => row.voice !== "v2")).problem).toBeTruthy();
  expect(measure(session.filter((row) => row.source === "room")).problem).toBeTruthy();
});

test("a right session has no wrong link, a swapped one has", () => {
  expect(measure(session)).toMatchObject({ problem: null, wrong: 0, links: 32 - 2 });
  expect(measure(session.map((row) => (row.voice === "v2" ? { ...row, owner: "f1" } : row))).wrong).toBeGreaterThan(0);
});
