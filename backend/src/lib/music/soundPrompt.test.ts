import { describe, expect, test } from "bun:test";
import { expandSoundPrompt } from "./soundPrompt";

const CLOSE = "No music, no voice.";
const run = (text: string, extra: { seconds?: number; loop?: boolean; maxChars?: number } = {}) => expandSoundPrompt(text, { maxChars: 600, ...extra });

describe("expandSoundPrompt", () => {
  test("dog barking becomes one bark of 3 to 5 s", async () => {
    const out = await run("dog barking");
    expect(out.expanded).toBe(true);
    expect(out.asked).toBe("dog barking");
    expect(out.prompt).toContain("bark");
    expect(out.prompt).toContain("one dog bark");
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
    expect(out.kind).toBe("event");
    expect(out.seconds).toBeGreaterThanOrEqual(3); expect(out.seconds).toBeLessThanOrEqual(5);
  });
  test("rain is an ambience of 10 to 30 s", async () => {
    const out = await run("rain");
    expect(out.expanded).toBe(true);
    expect(out.prompt).toContain("rain");
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
    expect(out.kind).toBe("ambience");
    expect(out.seconds).toBeGreaterThanOrEqual(10); expect(out.seconds).toBeLessThanOrEqual(30);
  });
  test("3 knocks takes the count from the digit", async () => {
    const out = await run("3 knocks");
    expect(out.prompt).toContain("three knocks");
    expect(out.kind).toBe("event");
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
    expect((await run("two knocks")).prompt).toContain("two knocks");
  });
  test("door slam and thunder are events", async () => {
    for (const text of ["door slam", "thunder"]) {
      const out = await run(text);
      expect(out.expanded).toBe(true); expect(out.kind).toBe("event");
      expect(out.seconds).toBeLessThanOrEqual(5);
      expect(out.prompt.endsWith(CLOSE)).toBe(true);
    }
    expect((await run("door slam")).prompt).toContain("door");
    expect((await run("thunder")).prompt).toContain("thunder");
  });
  test("crackling fire gets a loop-range length", async () => {
    const out = await run("crackling fire");
    expect(out.prompt).toContain("fire");
    expect(out.seconds).toBeGreaterThanOrEqual(10); expect(out.seconds).toBeLessThanOrEqual(30);
  });
  test("footsteps on gravel keeps the person's words as the subject", async () => {
    const out = await run("footsteps on gravel");
    expect(out.kind).toBe("event");
    expect(out.prompt).toContain("footsteps on gravel");
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
  });
  test("crowd noise and ocean waves are ambience", async () => {
    for (const text of ["crowd noise", "ocean waves"]) {
      const out = await run(text);
      expect(out.kind).toBe("ambience"); expect(out.expanded).toBe(true);
      expect(out.seconds).toBeGreaterThanOrEqual(10);
    }
  });
  test("zzz falls back to a 4 s event", async () => {
    const out = await run("zzz");
    expect(out).toMatchObject({ expanded: true, kind: "event", seconds: 4 });
    expect(out.prompt).toContain("zzz");
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
  });
  test("the expansion names the count, environment, distance and texture in order", async () => {
    const out = await run("dog barking");
    const p = out.prompt;
    expect(p.indexOf("dog bark")).toBeLessThan(p.indexOf(" in "));
    expect(p.indexOf(" in ")).toBeLessThan(p.indexOf("distance"));
    expect(p.indexOf("distance")).toBeLessThan(p.indexOf(CLOSE));
  });
  test("accents and capitals still match", async () => {
    expect((await run("LLUVIA RAIN Ñ")).kind).toBe("ambience");
    expect((await run("Thündér")).expanded).toBe(true);
  });
  test("a detailed input is returned unchanged", async () => {
    const text = "a heavy wooden door slamming shut in a stone hallway with a long echo that fades away slowly";
    const out = await run(text);
    expect(out).toMatchObject({ prompt: text, expanded: false });
    expect(out.asked).toBeUndefined();
  });
  test("a distance word or an environment word makes it not thin", async () => {
    expect((await run("distant thunder")).expanded).toBe(false);
    expect((await run("rain in the forest")).expanded).toBe(false);
    expect((await run("kitchen")).expanded).toBe(false);
  });
  test("the person's seconds win, a loop with none uses 15, otherwise the row decides", async () => {
    expect((await run("dog barking", { seconds: 9 })).seconds).toBe(9);
    expect((await run("rain", { loop: true })).seconds).toBe(15);
    expect((await run("rain", { loop: true, seconds: 30 })).seconds).toBe(30);
    expect((await run("dog barking")).seconds).toBeLessThanOrEqual(5);
  });
  test("a 40 char limit still ends with the closing line", async () => {
    const out = await run("dog barking", { maxChars: 40 });
    expect(out.prompt.length).toBeLessThanOrEqual(40);
    expect(out.prompt.endsWith(CLOSE)).toBe(true);
    expect(out.prompt).not.toMatch(/,\s+No music/);
    expect(out.prompt).toContain("dog bark");
  });
  test("the cap never goes above 600", async () => {
    const out = await run("zzz", { maxChars: 5000 });
    expect(out.prompt.length).toBeLessThanOrEqual(600);
  });
  test("a rewrite that returns null or throws falls back to the deterministic prompt", async () => {
    const plain = await run("dog barking");
    expect((await expandSoundPrompt("dog barking", { maxChars: 600, rewrite: async () => null })).prompt).toBe(plain.prompt);
    expect((await expandSoundPrompt("dog barking", { maxChars: 600, rewrite: async () => { throw new Error("down"); } })).prompt).toBe(plain.prompt);
  });
  test("a rewrite that answers is used, kept under the cap and still ends with the closing line", async () => {
    const out = await expandSoundPrompt("dog barking", { maxChars: 600, rewrite: async () => "A small dog barks twice in a yard" });
    expect(out.prompt).toBe(`A small dog barks twice in a yard. ${CLOSE}`);
    const long = await expandSoundPrompt("dog barking", { maxChars: 50, rewrite: async () => "A small dog barks twice in a yard at dusk with crickets" });
    expect(long.prompt.length).toBeLessThanOrEqual(50);
    expect(long.prompt.endsWith(CLOSE)).toBe(true);
  });
  test("a rewrite is not asked for an input that is not thin", async () => {
    let called = 0;
    await expandSoundPrompt("distant thunder", { maxChars: 600, rewrite: async () => { called++; return "x"; } });
    expect(called).toBe(0);
  });
});
