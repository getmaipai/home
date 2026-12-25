// CL-URGENT: what an urgent event interrupts. Anything the companion is doing that is not urgent (its own speech, a consolidation pass,
// a curiosity check) registers an abort here; an urgent cue calls them all. Bot-neutral: a robot, a phone or the web app registers the same way.
const running = new Map<number, { name: string; abort: () => void }>();
let next = 1;

/** Register something interruptible. Returns the function that ends it when it finishes on its own. */
export function beginActivity(name: string, abort: () => void): () => void {
  const id = next++;
  running.set(id, { name, abort });
  return () => { running.delete(id); };
}

/** Abort everything running; returns what was interrupted. An abort that throws never stops the alert. */
export function interruptActivities(): string[] {
  const stopped: string[] = [];
  for (const [id, activity] of [...running]) {
    running.delete(id);
    try { activity.abort(); } catch (err) { console.warn(`[urgent] could not stop ${activity.name}:`, err); }
    stopped.push(activity.name);
  }
  return stopped;
}
export const __resetActivities = () => { running.clear(); };
