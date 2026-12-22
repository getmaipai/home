export type GuidedState = { step: number; total: number; done: boolean };

export function startGuided(total: number): GuidedState {
  if (!Number.isInteger(total) || total < 1 || total > 50) {
    throw new Error("total must be a whole number from 1 to 50");
  }
  return { step: 1, total, done: false };
}

export function advance(s: GuidedState): GuidedState {
  if (s.done) return s;
  if (s.step < s.total) return { ...s, step: s.step + 1 };
  return { ...s, done: true };
}

export function goBack(s: GuidedState): GuidedState {
  if (s.done) return { ...s, done: false };
  return { ...s, step: Math.max(1, s.step - 1) };
}

export function stepLabel(s: GuidedState): string {
  if (s.done) return `Done: ${s.total} of ${s.total} steps`;
  return `Step ${s.step} of ${s.total}`;
}

export function parseGuided(value: unknown): GuidedState | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const { step, total, done } = v;
  if (typeof step !== "number" || !Number.isInteger(step)) return null;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 1 || total > 50) return null;
  if (step < 1 || step > total) return null;
  if (typeof done !== "boolean") return null;
  return { step, total, done };
}