import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appPackageProblems } from "@/lib/apps";
import { videoShape } from "./videoCreateApp";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { filmRuns, people } from "@/db/schema";
import { filmShelfRows } from "./videoCreateApp";
import type { PersonRow } from "@/types";
import { resetDb } from "../../../tests/reset-db";

const stamp = new Date().toISOString();
function addPerson(id: string, role: string): PersonRow {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((person) => person.id === id)!;
}
function addRun(personId: string, id: string, state: string, idea: string, parentId: string | null = null): void {
  db.insert(filmRuns).values({ id, personId, productionId: null, idea, planJson: null, state, stage: null, doneSteps: 0, totalSteps: 0, filmFileId: null, note: null, errorLine: null, goAhead: false, parentId, sceneKey: null, createdAt: stamp, updatedAt: stamp }).run();
}

beforeEach(() => resetDb());

describe("video creation details", () => {
  test("uses shape words for frame dimensions", () => {
    expect(videoShape(1920, 1080)).toBe("wide");
    expect(videoShape(1080, 1920)).toBe("tall");
    expect(videoShape(1080, 1080)).toBe("square");
  });

  test("does not expose an engine and model row", () => {
    const source = readFileSync(new URL("./videoCreateApp.ts", import.meta.url), "utf8");
    expect(source).not.toContain("Engine and model");
    expect(source).not.toContain("modelWords");
  });
});

describe("film library shelves", () => {
  test("making and unfinished scopes include only the viewer's own top-level runs with plain rows", () => {
    const viewer = addPerson("vf-viewer", "owner");
    const other = addPerson("vf-other", "adult");
    addRun(viewer.id, "vf-planning", "planning", "A quiet moonlit train crosses the valley tonight");
    addRun(viewer.id, "vf-running", "running", "Running film prompt");
    addRun(viewer.id, "vf-waiting", "waiting_for_go", "Waiting film prompt");
    addRun(viewer.id, "vf-failed", "failed", "Failed film prompt");
    addRun(viewer.id, "vf-cancelled", "cancelled", "Cancelled film prompt");
    addRun(viewer.id, "vf-child-run", "planning", "Hidden nested scene", "vf-parent");
    addRun(other.id, "vf-theirs", "planning", "Someone else's film");

    const making = filmShelfRows(viewer, ["planning", "running"]);
    const unfinished = filmShelfRows(viewer, ["waiting_for_go", "failed", "cancelled"]);
    expect(making.map((row) => row.id)).toEqual(["vf-planning", "vf-running"]);
    expect(unfinished.map((row) => row.id).sort()).toEqual(["vf-cancelled", "vf-failed", "vf-waiting"]);
    expect(making[0]).toEqual({ id: "vf-planning", title: "A quiet moonlit train crosses the…", subtitle: "Planning the film" });
    expect(making[1]?.subtitle).toBe("Making the shots");
    expect(unfinished.map((row) => row.subtitle).sort()).toEqual(["Did not finish", "Stopped", "Waiting for your go"]);
    for (const row of [...making, ...unfinished]) {
      expect(Object.keys(row).sort()).toEqual(["id", "subtitle", "title"]);
      expect(JSON.stringify(row)).not.toMatch(/model|\\d{3,4}\\s*[x×]\\s*\\d{3,4}/i);
    }
  });

  test("child and teen profiles receive no film rows", () => {
    const child = addPerson("vf-child", "child");
    const teen = addPerson("vf-teen", "teen");
    addRun(child.id, "vf-child-film", "planning", "A film");
    addRun(teen.id, "vf-teen-film", "failed", "A film");
    expect(filmShelfRows(child, ["planning"])).toEqual([]);
    expect(filmShelfRows(teen, ["failed"])).toEqual([]);
  });
});

test("Video empty message is not attached to a filtered index shelf", () => {
  const page = JSON.parse(readFileSync(new URL("../../../packages/video/pages/index.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  expect(page.body.some((node) => node.empty_state?.text?.includes("No videos yet"))).toBe(false);
});

test("Video library names saved channel videos and uses a reachable browse action", () => {
  const page = JSON.parse(readFileSync(new URL("../../../packages/video/pages/library.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const all = page.body.find((node) => node.type === "tabs")?.tabs.find((tab: Record<string, any>) => tab.id === "all");
  const shelf = all?.body.find((node: Record<string, any>) => node.type === "media_shelf" && node.heading === "Saved from channels");
  expect(shelf?.empty_state?.text).toBe("Nothing saved from channels yet. Videos you save from a channel show up here.");
  expect(shelf?.empty_state?.action_label).toBe("Browse channels");
  expect(shelf?.empty_state?.action?.navigate?.to).toBe("/apps/video/channel");
  expect(shelf?.empty_state?.text).not.toContain("No videos in the library yet.");
});

test("Edit and Studio pages show tool descriptions and hide clip-only Studio controls", () => {
  const edit = JSON.parse(readFileSync(new URL("../../../packages/video/pages/edit.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const studio = JSON.parse(readFileSync(new URL("../../../packages/video/pages/studio.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const shelf = edit.body.find((node) => node.type === "media_shelf");
  const studioSection = studio.body.find((node) => node.type === "section" && node.condition === "clip");
  const studioNode = studioSection?.children.find((node: Record<string, any>) => node.type === "studio");
  expect(shelf?.item_subtitle_field).toBe("{subtitle}");
  expect(studio.body.some((node) => node.heading === "Split into two clips")).toBe(false);
  expect(studioNode?.panels).not.toContain("level");
  expect(studioSection?.condition).toBe("clip");
});

test("Film maker inspiration uses the inspiration templates to fill its prompt", () => {
  const page = JSON.parse(readFileSync(new URL("../../../packages/video/pages/film-maker.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const shelf = page.body.find((node) => node.heading === "Inspiration");
  expect(shelf?.bind.params.scope).toBe("templates");
  expect(shelf?.bind.params.filter).toBe("inspiration");
  expect(shelf?.on_select.navigate.state.prompt).toBe("{prompt}");
});

test("Video first-run tours validate and point to package pages and Studio controls", async () => {
  const dir = fileURLToPath(new URL("../../../packages/video", import.meta.url));
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8")) as {
    contributes: { tours?: Array<{ id: string; version: number; starts_on: string; audience: string[]; steps: Array<{ id: string; target?: string; placement: string }> }> };
  };
  // A variable specifier keeps the spec package's own script out of Home's typecheck while still resolving it by package name.
  const validatorPath = "@maipai/spec/scripts/tour-validator.js";
  const { validateTour } = (await import(validatorPath)) as { validateTour: (...args: any[]) => any };
  const tours = manifest.contributes.tours ?? [];
  expect(tours.map((tour) => tour.id)).toEqual(["tour.video.create", "tour.video.edit-hub", "tour.video.studio"]); // the Create tour came with VC8
  expect(new Set(tours.map((tour) => tour.id)).size).toBe(tours.length);
  const pageIds = new Set(["edit.json", "studio.json"].map((file) => JSON.parse(readFileSync(`${dir}/pages/${file}`, "utf8")).id));
  for (const tour of tours) {
    expect(tour.version).toBe(1);
    // Create is adults only (it starts on the adult Create page) and has two steps; the Edit hub and Studio tours cover teens too and have three.
    const isCreate = tour.id === "tour.video.create";
    expect(tour.audience).toEqual(isCreate ? ["adult"] : ["adult", "teen"]);
    expect(tour.steps.length).toBe(isCreate ? 2 : 3);
    // The Create tour starts on the frontend's own tour key for /apps/video/create (Routes.tsx `packageTourPage`), not on a package page id.
    expect(isCreate ? tour.starts_on : pageIds.has(tour.starts_on.replace("page:", ""))).toBe(isCreate ? "page:video-create" : true);
    expect(validateTour(tour)).toEqual([]);
  }
  const byId = (id: string) => tours.find((tour) => tour.id === id);
  // A step with no target has nothing to anchor to, so the spec's validator allows only a centered card (the Create page has no tour targets).
  expect(byId("tour.video.create")?.steps.every((step) => !step.target && step.placement === "center")).toBe(true);
  expect(byId("tour.video.edit-hub")?.steps.every((step) => !step.target && step.placement === "center")).toBe(true);
  expect(byId("tour.video.studio")?.steps.map((step) => step.target)).toEqual(["studio.picture", "studio.split", "studio.export"]);
});

test("a finished film's row carries its file id and opens it in Studio; an unfinished one has none", async () => {
  const { filmRows } = await import("@/lib/films/pageFilm");
  const adult = addPerson("finisher", "owner");
  addRun(adult.id, "film-open", "waiting_for_go", "A short story");
  expect(filmRows(adult, "film-open")[0]).toMatchObject({ can_title: false, film_file_id: "" });
  addRun(adult.id, "film-done", "done", "A finished story");
  db.update(filmRuns).set({ filmFileId: "file-film-1" }).where(eq(filmRuns.id, "film-done")).run();
  expect(filmRows(adult, "film-done")[0]).toMatchObject({ can_title: true, film_file_id: "file-film-1" });
  const page = JSON.parse(readFileSync(new URL("../../../packages/video/pages/film-maker.json", import.meta.url), "utf8")) as { body: Array<Record<string, any>> };
  const shelf = page.body.find((node) => node.heading === "Your film");
  expect(shelf?.on_select.navigate.to).toBe("/apps/video/studio");
  expect(shelf?.on_select.navigate.state.clip).toBe("{film_file_id}");
});

test("the Video package passes the app loader's checks, so the app is not refused for everyone", () => {
  const dir = fileURLToPath(new URL("../../../packages/video", import.meta.url));
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
  expect(appPackageProblems(manifest, dir)).toEqual([]);
});
