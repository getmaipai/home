// COMP-16: a household's pronunciation fixes, applied to spoken text only.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { applyPronunciations, pronunciationsProblem, type Pronunciation } from "@/lib/speechPronunciations";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { synthesizeSpeech } from "@/lib/tts";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { startStackFixture, IDENTITY_HEADERS, type StackFixture } from "./stackFixture";

const list = (...pairs: Array<[string, string]>): Pronunciation[] => pairs.map(([word, say_as]) => ({ word, say_as }));

describe("applyPronunciations", () => {
  test("replaces a whole word and leaves a longer word that contains it alone", () => {
    expect(applyPronunciations("Nguyen is here. Nguyenne is not.", list(["Nguyen", "win"]))).toBe("win is here. Nguyenne is not.");
    expect(applyPronunciations("preNguyen and Nguyen2", list(["Nguyen", "win"]))).toBe("preNguyen and Nguyen2");
  });
  test("is case-insensitive", () => {
    expect(applyPronunciations("NGUYEN and nguyen and Nguyen", list(["Nguyen", "win"]))).toBe("win and win and win");
  });
  test("the longest word goes first", () => {
    expect(applyPronunciations("Mary Anne Nguyen", list(["Mary", "mare-ee"], ["Mary Anne", "mare-ee ann"]))).toBe("mare-ee ann Nguyen");
  });
  test("an empty list changes nothing", () => {
    const text = "Nguyen said 4:00 pm.";
    expect(applyPronunciations(text, [])).toBe(text);
  });
  test("accents and other scripts are words, and a neighbouring letter blocks a match", () => {
    expect(applyPronunciations("Café Zoë and Cafés", list(["café", "kaffay"], ["Zoë", "zo-ee"]))).toBe("kaffay zo-ee and Cafés");
  });
  test("regex characters in a word are literal", () => {
    expect(applyPronunciations("see C++ and a.b and (x)", list(["C++", "see plus plus"], ["a.b", "ay dot bee"], ["(x)", "ex"]))).toBe("see see plus plus and ay dot bee and ex");
    expect(applyPronunciations("axb", list(["a.b", "no"]))).toBe("axb");
  });
  test("a replacement is never expanded again", () => {
    expect(applyPronunciations("Nguyen", list(["Nguyen", "win Nguyen"], ["win", "lose"]))).toBe("win Nguyen");
    expect(applyPronunciations("a b", list(["a", "b"], ["b", "a"]))).toBe("b a");
  });
  test("a replacement with dollar signs is inserted as written", () => {
    expect(applyPronunciations("price", list(["price", "$& $1 dollars"]))).toBe("$& $1 dollars");
  });
});

describe("pronunciationsProblem", () => {
  test("accepts a good list and an empty one", () => {
    expect(pronunciationsProblem([])).toBeNull();
    expect(pronunciationsProblem(list(["Nguyen", "win"]))).toBeNull();
  });
  test("enforces the caps with plain messages", () => {
    expect(pronunciationsProblem(Array.from({ length: 201 }, (_, i) => ({ word: `w${i}`, say_as: "x" })))).toContain("at most 200");
    expect(pronunciationsProblem(Array.from({ length: 200 }, (_, i) => ({ word: `w${i}`, say_as: "x" })))).toBeNull();
    expect(pronunciationsProblem(list(["a".repeat(41), "x"]))).toContain("40 characters");
    expect(pronunciationsProblem(list(["a".repeat(40), "x"]))).toBeNull();
    expect(pronunciationsProblem(list(["word", "b".repeat(81)]))).toContain("80 characters");
    expect(pronunciationsProblem(list(["word", "b".repeat(80)]))).toBeNull();
  });
  test("refuses blanks, markup, speech tags, repeats and the wrong shape", () => {
    expect(pronunciationsProblem(list(["", "x"]))).toContain("Fill in both");
    expect(pronunciationsProblem(list(["word", "  "]))).toContain("Fill in both");
    expect(pronunciationsProblem(list(["word", "<b>win</b>"]))).toContain("symbols");
    expect(pronunciationsProblem(list(["word", "[laugh]"]))).toContain("symbols");
    expect(pronunciationsProblem(list(["word", "a\u0007b"]))).toContain("symbols");
    expect(pronunciationsProblem(list(["Word", "x"], ["word", "y"]))).toContain("twice");
    expect(pronunciationsProblem("nope")).toContain("list");
    expect(pronunciationsProblem([{ word: 1, say_as: "x" }])).toContain("needs a word");
  });
});

let fixture: StackFixture | undefined;
let spoken: string[] = [];
beforeEach(() => {
  resetDb();
  spoken = [];
  fixture = startStackFixture({
    "POST /v1/audio/speech": async (req) => { spoken.push(String((await req.formData()).get("text"))); return new Response(new Uint8Array(2048), { headers: { "content-type": "audio/wav", ...IDENTITY_HEADERS } }); },
  });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
});
afterEach(() => { fixture?.stop(); fixture = undefined; __resetStackEngineForTests(); });

describe("the household list reaches the speech engine, and only there", () => {
  test("synthesizeSpeech sends the fixed text; with no list it sends the text as normalized", async () => {
    expect((await synthesizeSpeech("Hello Nguyen.")).ok).toBe(true);
    expect(spoken[0]).toBe("Hello Nguyen.");
    expect(setHouseholdSettingValue("voice.pronunciations", list(["Nguyen", "win"])).ok).toBe(true);
    expect((await synthesizeSpeech("Hello nguyen, meet Nguyenne.")).ok).toBe(true);
    expect(spoken[1]).toBe("Hello win, meet Nguyenne.");
  });
  test("normalize: false text (a fixed reference line) is not touched", async () => {
    setHouseholdSettingValue("voice.pronunciations", list(["Nguyen", "win"]));
    await synthesizeSpeech("Nguyen", undefined, { normalize: false });
    expect(spoken[0]).toBe("Nguyen");
  });
  test("the saved list is only a setting: reading it back returns the written words", () => {
    setHouseholdSettingValue("voice.pronunciations", list(["Nguyen", "win"]));
    expect(getHouseholdSettingValue("voice.pronunciations")).toEqual(list(["Nguyen", "win"]));
  });
});

describe("the setting write", () => {
  async function household() {
    const owner = new TestClient();
    expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
    const mk = async (displayName: string, role: string) => {
      const created = (await (await owner.post("/api/people", { displayName, role, secret: "0000" })).json()) as { id: string };
      const client = new TestClient();
      expect((await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" })).status).toBe(200);
      return client;
    };
    return { owner, admin: await mk("Marsh", "admin"), adult: await mk("Bramble", "adult") };
  }
  const put = (client: TestClient, value: unknown) => client.put("/api/settings", { scope: "household", key: "voice.pronunciations", value });

  test("an owner or admin saves a list; an adult cannot", async () => {
    const h = await household();
    expect((await put(h.owner, list(["Nguyen", "win"]))).status).toBe(200);
    expect((await put(h.admin, list(["Nguyen", "win"], ["Siobhan", "shi-vawn"]))).status).toBe(200);
    expect(getHouseholdSettingValue("voice.pronunciations")).toEqual(list(["Nguyen", "win"], ["Siobhan", "shi-vawn"]));
    const refused = await put(h.adult, list(["Bad", "bad"]));
    expect(refused.status).toBe(403);
    expect(getHouseholdSettingValue("voice.pronunciations")).toEqual(list(["Nguyen", "win"], ["Siobhan", "shi-vawn"]));
  });
  test("caps are enforced on write with a plain message", async () => {
    const h = await household();
    const tooMany = await put(h.owner, Array.from({ length: 201 }, (_, i) => ({ word: `w${i}`, say_as: "x" })));
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: string }).error).toContain("at most 200");
    const longWord = await put(h.owner, list(["a".repeat(41), "x"]));
    expect(longWord.status).toBe(400);
    expect(((await longWord.json()) as { error: string }).error).toContain("40 characters");
    const markup = await put(h.owner, list(["word", "<script>"]));
    expect(markup.status).toBe(400);
  });
});
