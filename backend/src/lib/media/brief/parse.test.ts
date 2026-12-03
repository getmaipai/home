import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { detectLanguage, extractQuotes, parseWords } from "./parse";

describe("extractQuotes", () => {
  test("extracts exact spans from supported quote styles", () => {
    const cases: [string, string][] = [
      ['Marlow looks up and says "Not tonight, kid." Rain on the window.', "Not tonight, kid."],
      ['Lucia dice "Buenos días, mamá" mientras abre la ventana', "Buenos días, mamá"],
      ['“You never listen.”', "You never listen."], ['«Hola»', "Hola"],
      ['„Guten Tag“', "Guten Tag"], ['「你好」', "你好"],
      ['‘Wait here’', "Wait here"], ["'come back now'", "come back now"],
    ];
    for (const [input, quote] of cases) {
      expect(extractQuotes(input)).toEqual([quote]);
      for (const found of extractQuotes(input)) expect(input.includes(found)).toBe(true);
    }
  });

  test("ignores apostrophes and unmatched marks and preserves quote order", () => {
    expect(extractQuotes("the dog's bone and the cat's toy")).toEqual([]);
    expect(extractQuotes("don't stop, it's fine")).toEqual([]);
    expect(extractQuotes('He says "hello')).toEqual([]);
    expect(extractQuotes('"first" then «second»')).toEqual(["first", "second"]);
  });
});

describe("parseWords", () => {
  test("preserves the input and parses exclusions outside quotes", () => {
    const parse = (words: string) => parseWords({ words, surface: "video" });
    expect(parse("a quiet street at night, no cars").verbatim.exclusions).toEqual(["cars"]);
    expect(parse("a beach without people or boats").verbatim.exclusions).toEqual(["people", "boats"]);
    expect(parse("no cars, no people").verbatim.exclusions).toEqual(["cars", "people"]);
    expect(parse('He says "no way"').verbatim.exclusions).toEqual([]);
    expect(parse("sin música").verbatim.exclusions).toEqual(["música"]);
    expect(parse("a dog").verbatim.exclusions).toEqual([]);
    const raw = "  a dog  ";
    expect(parse(raw).verbatim.words).toBe(raw);
  });

  test("finds cast mentions and conservative names", () => {
    const cast = [{ id: "c1", name: "Iris" }, { id: "c2", name: "Rover" }];
    const result = parseWords({ words: "Iris and Rover walk along the beach at sunset", surface: "video", cast });
    expect(result.verbatim.names).toEqual(["Iris", "Rover"]);
    expect(result.castMatches.map(person => person.id)).toEqual(["c1", "c2"]);
    expect(parseWords({ words: "iris and rover", surface: "video", cast }).verbatim.names).toEqual(["iris", "rover"]);
    const names = (words: string) => parseWords({ words, surface: "video" }).verbatim.names;
    expect(names("Marlow looks up and says \"Not tonight, kid.\" Rain on the window.")).toEqual(["Marlow"]);
    expect(names("Two sisters, Nova and Clover, argue.")).toEqual(["Nova", "Clover"]);
    expect(names("a birthday card for Daisy")).toEqual(["Daisy"]);
    expect(names("put me in instead of Bruno")).toEqual(["Bruno"]);
    expect(names("Lucia dice \"Buenos días, mamá\" mientras abre la ventana")).toEqual(["Lucia"]);
    expect(names("Rain on the window.")).toEqual([]);
    expect(names("A dog")).toEqual([]);
    expect(names("Two people arguing")).toEqual([]);
  });

  test("detects language from scripts and stopwords", () => {
    expect(detectLanguage("a dog")).toBe("en");
    expect(detectLanguage("un gato duerme en el sofá")).toBe("es");
    expect(detectLanguage("一只小猫在雨中奔跑")).toBe("zh");
    expect(detectLanguage("Собака бежит по пляжу")).toBe("ru");
    expect(detectLanguage("Lucia dice \"Buenos días, mamá\" mientras abre la ventana")).toBe("es");
    expect(detectLanguage("")).toBe("en");
  });

  test("detects speech and respects surface behavior", () => {
    const speech = (words: string, surface: "video" | "image") => parseWords({ words, surface }).speech;
    expect(speech("two people arguing in a kitchen", "video")).toBe("voices_no_words");
    expect(speech('Marlow says "Not tonight, kid."', "video")).toBe("words_given");
    expect(speech("a woman talking to the camera", "video")).toBe("voices_no_words");
    expect(speech("a dog", "video")).toBe("none");
    expect(speech('a sign reading "hello"', "image")).toBe("none");
  });

  test("parses aspect, duration, and count", () => {
    const parse = (words: string) => parseWords({ words, surface: "video" });
    expect(parse("a mountain lake, 9:16").aspect).toBe("9:16");
    expect(parse("vertical video of a lake").aspect).toBe("9:16");
    expect(parse("a lake").aspect).toBeNull();
    expect(parse("a 10 second clip").seconds).toBe(10);
    expect(parse("two people arguing").count).toBe(2);
    expect(parse("a dog").count).toBeNull();
  });

  test("only assigns edit targets on edit surfaces", () => {
    const target = (words: string, surface: "edit" | "video" = "edit") => parseWords({ words, surface }).editTarget;
    expect(target("make it cooler")).toBeNull();
    expect(target("improve it")).toBeNull();
    expect(target("fix it")).toBeNull();
    expect(target("make it brighter")).toBe("light");
    expect(target("take off his hat")).toBe("object");
    expect(target("cut the boring start")).toBe("timing");
    expect(target("make it look like an old film")).toBe("style");
    expect(target("put me in instead of Bruno")).toBe("person");
    expect(target("make it warmer")).toBe("color");
    expect(target("make it brighter", "video")).toBeNull();
  });

  test("extracts voiceover scripts and delivery hints", () => {
    const parse = (words: string) => parseWords({ words, surface: "voiceover" });
    expect(parse("read this warmly: Welcome to our family recipe book.")).toMatchObject({ script: "Welcome to our family recipe book.", deliveryHint: "warm" });
    expect(parse("Tonight on the news: the town fair opens Saturday.").script).toBe("Tonight on the news: the town fair opens Saturday.");
    expect(parse("narrate the clip like a nature documentary").script).toBeNull();
  });

  test("is deterministic and has no service imports", () => {
    const input = { words: "Marlow says \"hello there\"", surface: "video" as const };
    expect(parseWords(input)).toEqual(parseWords(input));
    const source = readFileSync(new URL("./parse.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/@\/db|@\/lib\/llm|@\/lib\/cast/);
  });

  test("handles empty input", () => {
    expect(parseWords({ words: "", surface: "video" })).toMatchObject({
      verbatim: { words: "", quotes: [], names: [], exclusions: [], language: "en" },
      speech: "none", aspect: null, seconds: null, count: null, castMatches: [], editTarget: null, script: null, deliveryHint: null,
    });
  });
});
