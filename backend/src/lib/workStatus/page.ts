// PREP-29 long lists: a read carries one page of tasks, and counts and groups that cover every one of them.
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";

export const TASK_PAGE = 50;
export type TaskFilter = "left" | "done" | "all";
export interface TaskRead { offset?: number; filter?: TaskFilter }
type Task = WorkStatus["tasks"][number];

const isLeft = (task: Task): boolean => task.state !== "done" && task.state !== "skipped";

export function pageTasks(all: readonly Task[], read: TaskRead = {}): Pick<WorkStatus, "tasks" | "task_counts" | "groups" | "next_task_offset"> {
  const done = all.filter((task) => task.state === "done").length;
  const groups = new Map<string, { name: string; done: number; total: number }>();
  for (const task of all) {
    if (!task.group) continue;
    const group = groups.get(task.group) ?? { name: task.group, done: 0, total: 0 };
    group.total++;
    if (task.state === "done") group.done++;
    groups.set(task.group, group);
  }
  const shown = read.filter === "left" ? all.filter(isLeft) : read.filter === "done" ? all.filter((task) => task.state === "done") : all;
  const from = Math.max(0, Math.floor(read.offset ?? 0));
  return {
    tasks: shown.slice(from, from + TASK_PAGE),
    task_counts: { total: all.length, done, left: all.filter(isLeft).length },
    groups: [...groups.values()],
    next_task_offset: from + TASK_PAGE < shown.length ? from + TASK_PAGE : null,
  };
}
