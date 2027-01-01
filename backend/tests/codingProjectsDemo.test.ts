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
  test("a top-level session names its project, so its sidebar row can lead with it", async () => {
    rig = startRig(); const sage = owner();
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id);
    const row = sqlite.query("SELECT repo, ledger FROM coding_sessions WHERE id = 'csess-demofailed'").get() as { repo: string; ledger: string };
    expect(JSON.parse(row.repo)).toMatchObject({ kind: "hub_folder", path: "projects/clover-site" });
    expect(JSON.parse(row.ledger).parent_session_id).toBeNull();
  });
  test("a demo answer has inline code, so a thread shows how a code chip reads", () => {
    rig = startRig(); const sage = owner();
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id);
    const rows = sqlite.query("SELECT parts FROM coding_messages WHERE session_id = 'csess-demopara3' AND role = 'agent'").all() as { parts: string }[];
    expect(rows.map((r) => r.parts).join()).toMatch(/`[^`]+`/);
  });
  test("nothing is seeded without the dev flag", async () => {
    rig = startRig(); const sage = owner();
    seedCodeDemoSessions(sqlite, sage.id);
    expect(await listProjects(sage)).toEqual([]);
  });
});

describe("no real hostname in the code UI", () => {
  test("the demo projects, computers and sessions never carry this machine's hostname", async () => {
    const { hostname } = await import("node:os");
    const host = hostname().replace(/\.local$/i, "").toLowerCase();
    rig = startRig(); const sage = owner();
    process.env.MAIPAI_DEV_SEED = "1";
    seedCodeDemoSessions(sqlite, sage.id);
    const projects = await listProjects(sage);
    const seeded = JSON.stringify({
      projects,
      computers: sqlite.query("SELECT * FROM coding_computers").all(),
      sessions: sqlite.query("SELECT * FROM coding_sessions").all(),
    }).toLowerCase();
    if (host.length > 3) expect(seeded).not.toContain(host);
    expect(projects.every((p) => p.computer_name === "This computer")).toBe(true);
  });
  test("a hub still named after its OS hostname shows the neutral label; a name the person set shows as given", async () => {
    const { hostname } = await import("node:os");
    const { getHubComputerLabel, setHubName } = await import("@/lib/hubIdentity");
    rig = startRig();
    expect(getHubComputerLabel()).toBe("This computer");
    setHubName(hostname().replace(/\.local$/i, ""));
    expect(getHubComputerLabel()).toBe("This computer");
    setHubName("Indigo Studio");
    expect(getHubComputerLabel()).toBe("Indigo Studio");
  });
});
