// P2-T10: the dev workbench seeds real project and worktree records (bramble-notes, clover-site) so the Projects screens read /api/code/projects.
import { afterEach, describe, expect, test } from "bun:test";
import { sqlite } from "@/db";
import { listProjects, listWorktrees } from "@/lib/codingProjects";
import { seedCodeDemoSessions } from "../../scripts/seedCodeDemo";
import { owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { rig?.restore(); delete process.env.MAIPAI_DEV_SEED; });

describe("the demo projects", () => {
  test("two projects with one worktree per demo session, the same on a second seed", async () => {
    rig = startRig(); const sage = owner();
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id); seedCodeDemoSessions(sqlite, sage.id);
    const projects = await listProjects(sage);
    expect(projects.map((p) => p.name)).toEqual(["bramble-notes", "clover-site"]);
    expect(projects[0]!.remote_url).toBe("https://example.com/example/bramble-notes.git");
    const clover = projects[1]!;
    const trees = await listWorktrees(sage, clover.id);
    expect(trees.some((t) => t.session_id === "csess-demodone" && t.branch === "maipai/add-a-dark-theme-to-the-site-h")).toBe(true);
    expect(trees.every((t) => t.branch.startsWith("maipai/"))).toBe(true);
    const all = (await Promise.all(projects.map((p) => listWorktrees(sage, p.id)))).flat();
    expect(all.length).toBe((sqlite.query("SELECT count(*) AS n FROM coding_sessions WHERE person_id = ?").get(sage.id) as { n: number }).n);
  });
  test("nothing is seeded without the dev flag", async () => {
    rig = startRig(); const sage = owner();
    seedCodeDemoSessions(sqlite, sage.id);
    expect(await listProjects(sage)).toEqual([]);
  });
});
