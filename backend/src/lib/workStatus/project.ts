// PREP-29: a background project a turn started, read from its own record.
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { loadProject } from "@/lib/projects/store";
import { clipLine } from "@/lib/workStatus/clip";
import { pageTasks, type TaskRead } from "@/lib/workStatus/page";
import type { PersonRow } from "@/types";
import type { Project } from "@/lib/projects/types";

const STATE: Record<Project["state"], WorkStatus["state"]> = { planned: "waiting", running: "working", done: "finished", failed: "problem", cancelled: "stopped" };
const STEP_WORDS: Record<string, string> = { text: "Writing", media: "Making media", tool: "Using a tool", assemble: "Putting it together", gate: "Checking it" };

export function projectStatus(person: PersonRow, id: string, read?: TaskRead): WorkStatus | null {
  const project = loadProject(id);
  if (!project || project.provenance.person !== person.id) return null;
  const ref = { kind: "project", id };
  const kinds = new Map(project.plan.steps.map((step) => [step.id, step.kind]));
  const failedGate = project.artifacts.some((artifact) => artifact.gate === "failed") && project.state !== "failed";
  const gateLine = "A check did not pass. Open it to decide what to do.";
  const title = clipLine(project.title, 120);
  return WorkStatus.parse({
    ref,
    goal: title ? { text: title, source: "title" } : null,
    state: failedGate ? "needs_you" : STATE[project.state],
    line: failedGate ? gateLine : project.error ? clipLine(project.error, 300) : null,
    progress: null,
    own_progress: null,
    needs_you: failedGate ? [{ id: `gate:${id}`, line: gateLine, ref, action: "open" }] : [],
    ...pageTasks(project.steps.map((step) => ({ id: step.stepId, text: STEP_WORDS[kinds.get(step.stepId) ?? ""] ?? "A step", state: step.state, steps: 0, helper: null })), read),
    helpers: [],
    results: project.artifacts.map((artifact) => ({ id: artifact.id, label: clipLine(artifact.path.split("/").pop() ?? "", 200) || "A file", state: artifact.gate === "failed" ? "failed" : artifact.gate === "pending" ? "pending" : "ready", line: null, at: artifact.createdAt, open: null, thumb: null })),
    claim_gap: null,
    provenance: "Read from the project record",
    hlc: project.hlc,
  });
}

/** The ids of the projects a chat started for this person, oldest first. */
export function projectIdsOfChat(person: PersonRow, conversationId: string): string[] {
  return db.select({ id: projects.id }).from(projects)
    .where(sql`${eq(projects.person, person.id)} AND json_extract(${projects.provenance}, '$.conversationId') = ${conversationId}`)
    .orderBy(projects.createdAt).all().map((row) => row.id);
}
