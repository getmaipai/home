// The background commands a running coding turn reports (Claude Code only: its adapter publishes `async_task_*` updates).
// Held in memory on purpose: the adapter program ends with the turn, and its commands with it, so there is nothing to keep.

export interface BackgroundTask { id: string; name: string; description: string | null; monitor: boolean; can_stop: boolean }
export type StopOutcome = "stopped" | "refused" | "gone";
type Stopper = (taskId: string) => Promise<boolean>;

const live = new Map<string, { tasks: Map<string, BackgroundTask>; stop: Stopper }>();

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** One turn's list: `note` takes each adapter update, `close` empties it. */
export function openBackground(sessionId: string, stop: Stopper): { note(update: Record<string, unknown>): void; close(): void } {
  const entry = { tasks: new Map<string, BackgroundTask>(), stop };
  live.set(sessionId, entry);
  return {
    note(update) {
      const id = text(update.asyncTaskId, 200);
      if (!id) return;
      if (update.sessionUpdate === "async_task_spawned") {
        const monitor = update.taskType === "monitor";
        entry.tasks.set(id, { id, name: text(update.name, 300) || text(update.description, 300) || id, description: text(update.description, 300) || null, monitor, can_stop: update.canStop === true });
      } else if (update.sessionUpdate === "async_task_state_update" && update.state !== "running" && update.state !== "paused") entry.tasks.delete(id);
    },
    close() { if (live.get(sessionId) === entry) live.delete(sessionId); },
  };
}

export const listBackground = (sessionId: string): BackgroundTask[] => [...(live.get(sessionId)?.tasks.values() ?? [])];

/** Stops exactly one background command of this session; the turn itself keeps running. */
export async function stopBackground(sessionId: string, taskId: string): Promise<StopOutcome> {
  const entry = live.get(sessionId); const task = entry?.tasks.get(taskId);
  if (!entry || !task) return "gone";
  if (!task.can_stop) return "refused";
  if (!(await entry.stop(taskId).catch(() => false))) return "refused";
  entry.tasks.delete(taskId);
  return "stopped";
}

export function __resetBackgroundForTests(): void { live.clear(); }
