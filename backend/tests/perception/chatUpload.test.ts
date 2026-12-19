// PERCEPT-25 (rules I5, I8): a picture question in chat uses the loop and what Home remembers, and teaches Home nothing.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { answerUpload, type UploadDeps } from "@/lib/perception/chatUpload";
import { rememberThing } from "@/lib/perception/thingMemory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";

const SHA = "a".repeat(64);
const vec = (hot: number) => Array.from({ length: 16 }, (_, i) => (i === hot ? 1 : 0));
const print = (hot: number) => ({ model_id: "dinov2", model_sha256: SHA, dim: 16, embedding: vec(hot) });
const picture = new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]);
let queries: string[] = [];
const deps = (over: Partial<UploadDeps> = {}): UploadDeps => ({
  companion: null,
  now: () => 0,
  fingerprint: async () => print(9),
  screen: { classify: async () => "media", readText: async () => ({ lines: [{ text: "The Long Voyage" }], language: "en" }) },
  search: async (q) => { queries.push(q); return { guess: "The Long Voyage", confidence: 0.9 }; },
  maySearch: () => true,
  mayName: () => true,
  ...over,
});
beforeEach(() => { resetDb(); queries = []; setHouseholdSettingValue("perception.thing_memory", true); });
const rows = () => db.select().from(thingMemory).all().length;

test("a remembered thing is answered from memory, with no search and nothing written", async () => {
  rememberThing({ companion: null, kind: "kettle", brand: "Acme", source: "source-kitchen", at: "2026-12-17T10:00:00.000Z", fingerprint: print(9) });
  const before = rows();
  expect(await answerUpload(picture, deps())).toMatchObject({ answer: "Acme kettle", sure: true, from: "memory" });
  expect(queries).toEqual([]);
  expect(rows()).toBe(before);
});

test("an unknown picture goes through the loop and teaches nothing", async () => {
  expect(await answerUpload(picture, deps())).toMatchObject({ answer: "The Long Voyage", sure: true, from: "looking" });
  expect(queries).toEqual(["The Long Voyage"]);
  expect(rows()).toBe(0);
});

test("child and teen gates stop the search and withhold a name", async () => {
  expect(await answerUpload(picture, deps({ maySearch: () => false }))).toMatchObject({ answer: null, sure: false });
  expect(queries).toEqual([]);
  rememberThing({ companion: null, kind: "game", brand: "Night Terrors", source: "s", at: "2026-12-17T10:00:00.000Z", fingerprint: print(9) });
  const out = await answerUpload(picture, deps({ mayName: () => false }));
  expect(out).toMatchObject({ answer: null, withheld: true });
  expect(JSON.stringify(out)).not.toContain("Night Terrors");
});

test("a private screen is never said and never searched", async () => {
  const out = await answerUpload(picture, deps({ screen: { classify: async () => "private", readText: async () => ({ lines: [{ text: "Nova: dinner at eight" }], language: "en" }) } }));
  expect(out).toMatchObject({ answer: null, sure: false });
  expect(queries).toEqual([]);
  expect(JSON.stringify(out)).not.toContain("dinner");
});

test("a fingerprint or screen failure still gives an answer object, not an error", async () => {
  const out = await answerUpload(picture, deps({ fingerprint: async () => { throw new Error("no model"); } }));
  expect(out).toMatchObject({ answer: "The Long Voyage", from: "looking" });
});

test("asking twice answers the same and deletes nothing", async () => {
  rememberThing({ companion: null, kind: "kettle", brand: "Acme", source: "s", at: "2026-12-17T10:00:00.000Z", fingerprint: print(9) });
  const first = await answerUpload(picture, deps());
  expect(await answerUpload(picture, deps())).toEqual(first);
  expect(first.from).toBe("memory");
  expect(rows()).toBe(1);
});
