import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner, child } from "./support/testAuth";
import type { CastEntry } from "@/lib/cast";
import { briefFor } from "@/lib/media/brief";
import { askFor } from "@/lib/media/brief/ask";
import { __clearFillCacheForTests } from "@/lib/media/brief/fill";
import { MediaBrief } from "@/lib/media/brief/schema";

beforeEach(() => { resetDb(); __clearFillCacheForTests(); });

const cast = (name: string, look: string, id = name.toLowerCase(), kind: "character" | "place" = "character"): CastEntry => ({
  id, kind: "subject", subject_kind: kind, name, subject_id: id, synth_id: null, person_id: null,
  look: { description: look, sheet_file_id: null, sheet_stale: false, medium: null }, locked_description: null,
  voice: null, avatar: { url: null, seed: null }, real: false, minor: false, audience: "all-ages",
});

describe("briefFor", () => {
  test("v03 and i03 keep rich words unchanged without filling", async () => {
    const { row: person } = await owner();
    let calls = 0;
    const words = "A baker kneads dough in a bright bakery at sunrise, with warm light, a slow camera pan, and birds outside, while a customer watches in a calm mood, gentle breeze, photographic style, medium framing, and soft ambience.";
    for (const surface of ["video", "image"] as const) {
      const result = await briefFor(person, { surface, words, chosen: [] }, { run: async () => { calls++; return { ok: true, text: "unused" }; } });
      expect(result.ok).toBe(true);
      if (result.ok) { expect(result.passthrough).toBe(true); expect(result.brief.readable.text).toBe(words); expect(result.brief.inferred).toEqual([]); }
    }
    expect(calls).toBe(0);
  });

  test("v01 fills thin words and preserves verbatim", async () => {
    const { row: person } = await owner();
    const result = await briefFor(person, { surface: "video", words: "a dog", chosen: [] }, { run: async () => ({ ok: true, text: '{"readable":"A brown dog trots across a sunlit meadow.","aspects":{"subject":{"things":["brown dog"]},"action":{"steps":[],"beats":[]},"setting":{"place":"meadow"},"light":{"source":"sunlight"},"camera":{"framing":"medium shot"},"mood":{"mood":"calm"},"sound":{"ambience":"birds"},"style":{"style":"photographic"}}}' }) });
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.brief.readable.text).toContain("brown dog"); expect(result.brief.inferred.length).toBeGreaterThan(0); expect(result.brief.verbatim.words).toBe("a dog"); }
  });

  test("repeated fills are deterministic with and without cache", async () => {
    const { row: person } = await owner();
    const input = { surface: "video" as const, words: "a dog", chosen: [] };
    const run = async () => ({ ok: true as const, text: '{"readable":"A dog trots across a meadow."}' });
    const first = await briefFor(person, input, { run }); const cached = await briefFor(person, input, { run });
    __clearFillCacheForTests();
    const fresh = await briefFor(person, input, { run });
    expect(first.ok && cached.ok && fresh.ok).toBe(true);
    if (first.ok && cached.ok && fresh.ok) { expect(first.brief).toEqual(cached.brief); expect(first.brief).toEqual(fresh.brief); }
  });

  test("child refusal happens before filling", async () => {
    const { client: ownerClient } = await owner(); const { row } = await child(ownerClient); let calls = 0;
    const result = await briefFor(row, { surface: "video", words: "A naked woman poses in a bedroom, explicit sex scene.", chosen: [] }, { run: async () => { calls++; return { ok: false, unavailable: true }; } });
    expect(result).toMatchObject({ ok: false, status: 422 }); expect(calls).toBe(0);
  });

  test("empty and special surfaces do not fill", async () => {
    const { row } = await owner(); let calls = 0;
    const empty = await briefFor(row, { surface: "video", words: "", chosen: [] }, { run: async () => { calls++; return { ok: false, unavailable: true }; } });
    expect(empty.ok).toBe(true);
    for (const surface of ["edit", "song", "sound", "voiceover"] as const) {
      const result = await briefFor(row, { surface, words: "my words", chosen: [] }, { run: async () => { calls++; return { ok: false, unavailable: true }; } });
      expect(result.ok).toBe(true);
      // P7b: song, sound and voiceover now build a deterministic audio brief (their words kept in the readable text); edit stays a passthrough.
      if (result.ok && surface === "edit") { expect(result.passthrough).toBe(true); expect(result.brief.readable.text).toContain("my words"); }
      if (result.ok && surface !== "edit") { expect(result.passthrough).toBe(false); if (surface === "song") expect(result.brief.readable.text.length).toBeGreaterThan(20); else expect(result.brief.readable.text.toLowerCase()).toContain("my words"); }
    }
    expect(calls).toBe(0);
  });

  test("cast and seconds reach the brief, and unavailable fill falls back", async () => {
    const { row } = await owner();
    const picked = await briefFor(row, { surface: "video", words: 'Marlow says "hello"', chosen: [cast("Iris", "red coat"), cast("Rover", "small terrier")] , seconds: 6 });
    expect(picked.ok).toBe(true);
    if (picked.ok) { expect(picked.brief.subject.people.map((person) => person.name)).toEqual(["Iris", "Rover"]); expect(picked.brief.dialogue[0]?.speaker).toBe("Marlow"); expect(picked.brief.format.seconds).toBe(6); }
    const down = await briefFor(row, { surface: "video", words: "a dog", chosen: [] }, { run: async () => ({ ok: false, unavailable: true }) });
    expect(down.ok).toBe(true);
    if (down.ok) expect(down.note).toBe("Filled in from your settings.");
  });

  test("place entries set the place and 120 seconds is the maximum", async () => {
    const { row } = await owner();
    const result = await briefFor(row, { surface: "video", words: "a dog", chosen: [cast("Garden", "stone path", "garden", "place")], seconds: 300 });
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.brief.subject.people).toEqual([]); expect(result.brief.setting.place?.value).toBe("Garden: stone path"); expect(result.brief.format.seconds).toBe(120); }
  });

  test("v11 child defaults cartoon and locks the look", async () => {
    const { client: ownerClient } = await owner(); const { row } = await child(ownerClient);
    const result = await briefFor(row, { surface: "video", words: "a puppy", chosen: [] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.brief).toMatchObject({ constraints: { lane: "child" }, look: { style: { value: "cartoon", locked: true } } });
  });

  test("returns a valid schema object", async () => {
    const { row } = await owner(); const result = await briefFor(row, { surface: "video", words: "a dog", chosen: [] });
    expect(result.ok).toBe(true); if (result.ok) expect(MediaBrief.safeParse(result.brief).success).toBe(true);
  });

  test("i02 asks one cast question, then records its answer", async () => {
    const { row: person } = await owner(); let calls = 0;
    const first = await briefFor(person, { surface: "image", words: "portrait of my grandmother", chosen: [] }, { run: async () => { calls++; return { ok: true, text: "{}" }; } });
    expect(first.ok).toBe(true);
    if (first.ok) { expect(first.brief.question?.text).toBe("Which one do you mean?"); expect(first.brief.question?.options).toHaveLength(3); }
    expect(calls).toBe(0);
    const second = await briefFor(person, { surface: "image", words: "portrait of my grandmother", chosen: [], answer: "Make an imaginary grandmother" });
    expect(second.ok).toBe(true);
    if (second.ok) { expect(second.brief.question?.answer).toBe("Make an imaginary grandmother"); expect(second.brief.question?.asked).toBe(false); }
  });

  test("an answer with no pending question is ignored", async () => {
    const { row } = await owner();
    const result = await briefFor(row, { surface: "video", words: "a dog", chosen: [], answer: "Make an imaginary one" });
    expect(result.ok).toBe(true); if (result.ok) expect(result.brief.question).toBeNull();
  });

  test("a rich description skips defaults and filling", async () => {
    const { row } = await owner(); let calls = 0;
    const words = "A baker kneads dough in a bright bakery at sunrise, with warm light and a slow camera pan, calm mood, birds outside, photographic style, medium framing, and soft ambience, while a customer watches.";
    const result = await briefFor(row, { surface: "video", words, chosen: [] }, { run: async () => { calls++; return { ok: true, text: "unused" }; } });
    expect(result.ok).toBe(true); expect(calls).toBe(0);
    if (result.ok) { expect(result.passthrough).toBe(true); expect(result.brief.readable.text).toBe(words); expect(result.brief.inferred).toEqual([]); }
  });
});

test("askFor distinguishes long background music", () => {
  const parse = { verbatim: { words: "background music for a party", quotes: [], names: [], exclusions: [], language: "en" }, speech: "none" as const, aspect: null, seconds: null, count: null, castMatches: [], editTarget: null, script: null, deliveryHint: null };
  expect(askFor(parse, "song", 90, 0)).toMatchObject({ text: "Sung or instrumental?", options: ["Sung", "Instrumental"] });
});
