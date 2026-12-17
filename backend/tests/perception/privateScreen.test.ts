// PERCEPT-20 (rule I5): the screen is sorted before its text is read. Private or unsure means no text, no query and no memory.
import { beforeEach, expect, spyOn, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { buildOutboundQuery } from "@/lib/perception/outboundWords";
import { lookAtScreen, screenEvidence, type ScreenDeps } from "@/lib/perception/privateScreen";
import { resetDb } from "../reset-db";

const picture = new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]);
let reads = 0;
const deps = (verdict: unknown, lines = ["Nova: dinner at eight?", "Sage: yes, bring the bread"]): ScreenDeps => ({
  classify: async () => verdict as never,
  readText: async () => { reads++; return { lines: lines.map((text) => ({ text })), language: "en" }; },
});

beforeEach(() => { resetDb(); reads = 0; });

test("a messages screen yields no text, no query and no memory", async () => {
  const written: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level).mockImplementation((...args: unknown[]) => { written.push(args.map(String).join(" ")); }));
  const look = await lookAtScreen(picture, deps("private"));
  expect(look).toEqual({ screen: "private", lines: [], language: "und" });
  expect(reads).toBe(0);
  expect(buildOutboundQuery(screenEvidence(look))).toBeNull();
  expect(db.select().from(thingMemory).all()).toEqual([]);
  expect(written.join("\n")).not.toContain("dinner");
  spies.forEach((s) => s.mockRestore());
});

test("unsure, an unknown verdict and a failing classifier all count as private", async () => {
  for (const verdict of ["unsure", "maybe", undefined, ""]) {
    expect((await lookAtScreen(picture, deps(verdict))).lines).toEqual([]);
  }
  const failing: ScreenDeps = { ...deps("media"), classify: async () => { throw new Error("model gone"); } };
  expect(await lookAtScreen(picture, failing)).toEqual({ screen: "unsure", lines: [], language: "und" });
  expect(reads).toBe(0);
});

test("a film or a public screen is read, and its words may be searched", async () => {
  const look = await lookAtScreen(picture, deps("media", ["The Long Voyage", "Season 2"]));
  expect(look).toEqual({ screen: "media", lines: ["The Long Voyage", "Season 2"], language: "en" });
  expect(buildOutboundQuery(screenEvidence(look))).toBe("The Long Voyage Season 2");
});

test("a reader that fails gives no lines and no error", async () => {
  const broken: ScreenDeps = { ...deps("media"), readText: async () => { throw new Error("no reader"); } };
  expect(await lookAtScreen(picture, broken)).toEqual({ screen: "media", lines: [], language: "und" });
});
