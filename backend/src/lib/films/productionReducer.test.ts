import { describe, expect, test } from "bun:test";
import { reduceProduction } from "./productionReducer";
import type { FilmRun } from "./store";

const run: FilmRun = { id: "run1", person_id: "p1", production_id: "prod1", idea: "idea", plan: null, faceless: false, stills_first: false, boot_resumes: 0, music_file_id: null, state: "running", stage: "Clips", done_steps: 1, total_steps: 4, film_file_id: null, note: null, error_line: null, go_ahead: true, parent_id: null, scene_key: null, created_at: "created", updated_at: "updated" };

describe("production reducer", () => {
  test("applies events without mutating the previous state and preserves identity", () => {
    const event = { state: "failed" as const, error_line: "retry", done_steps: 2 };
    const next = reduceProduction(run, event);
    expect(run.state).toBe("running");
    expect(next).toMatchObject({ ...run, ...event });
    expect(next.id).toBe(run.id);
    expect(next.person_id).toBe(run.person_id);
  });
  test("replaying the same event is idempotent", () => {
    const event = { state: "done" as const, film_file_id: "file1", done_steps: 4 };
    expect(reduceProduction(reduceProduction(run, event), event)).toEqual(reduceProduction(run, event));
  });
});
