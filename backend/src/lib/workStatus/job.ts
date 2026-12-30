// PREP-29: one picture, clip, song, film or other piece of the viewer's work, as Activity already shows it. Its lock and
// child-label rules are Activity's (lib/activity.ts); nothing is judged again here.
import { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { activityItem, type ActivityItem, type ActivityState } from "@/lib/activity";
import { getDeviceId6 } from "@/lib/deviceId";
import { clipLine } from "@/lib/workStatus/clip";
import { pageTasks, type TaskRead } from "@/lib/workStatus/page";
import type { PersonRow } from "@/types";

const STATE: Record<ActivityState, WorkStatus["state"]> = { waiting: "waiting", making: "working", done: "finished", attention: "needs_you", failed: "problem" };
const TASK: Record<ActivityState, WorkStatus["tasks"][number]["state"]> = { waiting: "pending", making: "running", done: "done", attention: "pending", failed: "failed" };

const ABOUT: Record<ActivityItem["source"], string> = { picture: "A picture being made for you.", video: "A video being made for you.", song: "A song or sound being made for you.", job: "Work the hub is doing for you." };

export const jobTask = (item: ActivityItem): WorkStatus["tasks"][number] => ({ id: item.id, text: clipLine(item.title, 200) || "A job", state: TASK[item.state], steps: 0, helper: null, about: ABOUT[item.source] });

export const jobResults = (item: ActivityItem): WorkStatus["results"] =>
  item.state === "done" ? [{ id: item.id, label: clipLine(item.title, 200) || "A job", state: "ready", line: null, at: item.at, open: item.href, thumb: item.thumbnailUrl ?? null }] : [];

export function jobStatus(person: PersonRow, id: string, read?: TaskRead): WorkStatus | null {
  const item = activityItem(person, id);
  if (!item) return null;
  const ref = { kind: "job", id };
  const line = item.line ? clipLine(item.line, 300) : null;
  const goal = clipLine(item.title, 120);
  return WorkStatus.parse({
    ref,
    goal: goal ? { text: goal, source: "title" } : null,
    state: STATE[item.state],
    line,
    progress: null,
    own_progress: null,
    needs_you: item.state === "attention" ? [{ id, line: line ?? "Waiting for your answer", ref, action: "open" }] : [],
    ...pageTasks([jobTask(item)], read),
    helpers: [],
    results: jobResults(item),
    claim_gap: null,
    provenance: "Read from the job record",
    hlc: `${Date.parse(item.at) || 0}:0:${getDeviceId6()}`,
  });
}
