// FILM-TEMPLATES-01: Bond montage, Busy life, Time passes, and the film's total time on the approval.
import { describe, expect, test } from "bun:test";
import { FILM_TEMPLATES, templateById, templatePlannerData } from "@/lib/films/templates";
import { filmTotalLine } from "@/lib/films/filmTotal";
import type { FilmPlan } from "@/lib/films/plan";

const shot = (id: string, extra: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "wide", still: "Rover sits by the kitchen window in soft light.", motion: "slow push in", seconds: 5, ...extra });
const mk = (n: number): FilmPlan => ({ title: "Rover", summary: "A dog.", cast: [{ name: "Rover", kind: "character", locked: "Brown dog." }], shots: Array.from({ length: n }, (_, i) => shot(`s${i}`)), music: "Piano.", credits: [] }) as FilmPlan;

describe("template cards", () => {
  test("three cards, each with a title, a plain subtitle and planner rules", () => {
    expect(FILM_TEMPLATES.map((t) => t.id)).toEqual(["bond-montage", "busy-life", "time-passes"]);
    for (const t of FILM_TEMPLATES) { expect(t.subtitle.length).toBeGreaterThan(10); expect(t.rules.length).toBeGreaterThan(40); }
  });
  test("each card carries its rule", () => {
    expect(templateById("bond-montage")!.rules).toMatch(/4 to 6/);
    expect(templateById("busy-life")!.rules).toMatch(/2 to 3 seconds/);
    expect(templateById("time-passes")!.rules).toMatch(/match cut/i);
    expect(templateById("time-passes")!.rules).toMatch(/identical/i);
  });
  test("an unknown or empty id gives no planner data", () => {
    expect(templatePlannerData("banana")).toBeUndefined();
    expect(templatePlannerData("none")).toBeUndefined();
  });
});

describe("total time in plain words", () => {
  test("seconds for a short film, minutes past a minute", () => {
    expect(filmTotalLine(mk(2))).toMatch(/^The finished film runs about \d+ seconds, with its title and credits\.$/);
    expect(filmTotalLine(mk(12))).toMatch(/about 1 minute \d+ seconds/);
  });
  test("a skipped shot is not counted", () => {
    const plan = mk(3); plan.shots[1] = { ...plan.shots[1]!, kept: false };
    expect(filmTotalLine(plan)).not.toBe(filmTotalLine(mk(3)));
  });
});
