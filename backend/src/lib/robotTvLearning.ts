/** Process-local aggregates only: no audio, transcript, caption or voice print. */
export const TV_QUIET_MS = 120_000;
const SPREAD = 0.12;
const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
type Candidate = { direction: number; first: number; last: number; count: number; confidence: number };
const pending = new Map<string, object>();
export function beginTvObservation(deviceId: string): () => boolean {
  const token = {};
  pending.set(deviceId, token);
  return () => { const valid = pending.get(deviceId) === token; if (valid) pending.delete(deviceId); return valid; };
}
const candidates = new Map<string, Candidate>();
/** What the learner holds, for tests and diagnostics: the places it is watching and which robots have an observation under way. */
export function learnedTvSnapshot(): { candidates: Array<[string, Candidate]>; pending: string[] } { return { candidates: [...candidates].map(([id, c]) => [id, { ...c }]), pending: [...pending.keys()] }; }
export function forgetLearnedTv(deviceId: string): void { candidates.delete(deviceId); pending.delete(deviceId); }
export function clearLearnedTv(): void { candidates.clear(); pending.clear(); }
export function expireLearnedTv(now = Date.now()): void {
  for (const [id, state] of candidates) if (now < state.last || now - state.last >= TV_QUIET_MS) candidates.delete(id);
}
const sweeper = setInterval(expireLearnedTv, 30_000);
sweeper.unref();

export function observeTvDirection(input: { deviceId: string; direction?: number; background: boolean; corroborated?: boolean; person?: boolean; now?: number }): boolean {
  const now = input.now ?? Date.now();
  expireLearnedTv(now);
  const direction = input.direction;
  if (input.person || direction === undefined || !Number.isFinite(direction) || !input.background) {
    forgetLearnedTv(input.deviceId);
    return false;
  }
  let state = candidates.get(input.deviceId);
  if (state && gap(direction, state.direction) > SPREAD) { forgetLearnedTv(input.deviceId); state = undefined; }
  if (!state) {
    if (candidates.size >= 256) candidates.delete(candidates.keys().next().value!);
    state = { direction, first: now, last: now, count: 1, confidence: 1 };
    candidates.set(input.deviceId, state);
    return false;
  }
  // Repeated requests and short bursts cannot teach a direction.
  if (now - state.last >= 15_000) {
    state.count++;
    state.confidence = Math.min(12, state.confidence + (input.corroborated ? 1.5 : 1));
    state.last = now;
  }
  return now - state.first >= 180_000 && state.count >= 8 && state.confidence >= 10;
}
