import { describe, expect, test } from "bun:test";
import { planFor } from "@/lib/longform/runner";
import type { Bible, Outline, Treatment } from "@/lib/longform/stages";
import type { ShotList } from "@/lib/longform/scripts";

const bible = (names: string[]): Bible => ({ cast: names.map((name) => ({ name, description: `${name} description` })), locations: [], music: [], rules: [] });
const scene = (cast: string[]): Outline["scenes"][number] => ({ key: "scene-1", title: "Scene", location: "Tower", cast, beat: "A beat" });
const treatment: Treatment = { title: "Film", logline: "A logline", look: "35mm", tone: "quiet", summary: "A summary" };
const shot = (still: string, who?: string): ShotList["shots"][number] => ({ id: "shot-1", framing: "wide", still, motion: "moves", seconds: 5, ...(who ? { who } : {}) });
const makePlan = (shots: ShotList["shots"], cast: string[], entryCast: string[] = []) => planFor(shots, treatment, bible(cast), scene(entryCast), "", { first: false, last: false });

describe("long-form retry and cast matching", () => {
  test("a character is matched regardless of case and only as a whole word", () => {
    const plan = makePlan([shot("MARLOW climbs the tower."), shot("iris waits below.")], ["Marlow", "Iris", "Mar"]);
    expect(plan.cast.map((item) => item.name)).toEqual(["Marlow", "Iris"]);
  });

  test("a speaker named in who is cast even when the still does not name them", () => {
    const plan = makePlan([shot("A wide shot of the tower.", "Iris")], ["Marlow", "Iris"]);
    expect(plan.cast.map((item) => item.name)).toEqual(["Iris"]);
  });

  test("when no shot names anyone, the scene's outline cast is used, then the first character", () => {
    expect(makePlan([shot("A tower at dawn.")], ["Marlow", "Iris"], ["Iris"]).cast.map((item) => item.name)).toEqual(["Iris"]);
    expect(makePlan([shot("A tower at dawn.")], ["Marlow", "Iris"], []).cast.map((item) => item.name)).toEqual(["Marlow"]);
  });
});
