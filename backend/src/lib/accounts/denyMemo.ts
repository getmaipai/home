// DENY-MEMO-01: a deny is remembered for the conversation. In-memory only (module-level Maps,
// no database): a deny of a specific tool call (tool + canonical argument hash + optional target)
// blocks that exact ask again in the same conversation until the TTL lapses, without a new card.
// A timeout or an expiry is NOT a deny; an approval clears the memo. Keyed by conversationId plus
// denyHash, so another conversation, argument set or target is never blocked.

export const DENY_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const PARK_TTL_MS = 30 * 60 * 1000; // 30 minutes

export type AskOutcome = "approved" | "denied" | "timed_out" | "expired";

export interface DenyMemoKey {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  target?: string;
  now?: number;
}

// The two live maps: key is `${conversationId}\u0000${denyHash}`, value is the expiry timestamp.
const denies = new Map<string, number>();
const parked = new Map<string, number>();

// Canonical JSON with object keys sorted recursively, so two objects that differ only in key
// order hash the same. Arrays keep their order.
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(",")}}`;
}

export function denyHash(tool: string, args: Record<string, unknown>, target?: string): string {
  const payload = canonical({ tool, args, target });
  return new Bun.CryptoHasher("sha256").update(payload).digest("hex");
}

function memoKey(k: DenyMemoKey): string {
  return `${k.conversationId}\u0000${denyHash(k.tool, k.args, k.target)}`;
}

// Drop entries whose expiry has passed so the maps stay small; called on every write.
function purgeExpired(now: number): void {
  for (const [key, expiresAt] of denies) if (expiresAt <= now) denies.delete(key);
  for (const [key, expiresAt] of parked) if (expiresAt <= now) parked.delete(key);
}

export function recordAskAnswer(k: DenyMemoKey & { outcome: AskOutcome }): void {
  const now = k.now ?? Date.now();
  purgeExpired(now);
  const key = memoKey(k);
  if (k.outcome === "denied") {
    parked.delete(key);
    denies.set(key, now + DENY_TTL_MS);
  } else if (k.outcome === "approved") {
    denies.delete(key);
    parked.delete(key);
  } else {
    // "timed_out" and "expired" only clear the parked entry; they never store a deny.
    parked.delete(key);
  }
}

export function isDenied(k: DenyMemoKey): boolean {
  const now = k.now ?? Date.now();
  const expiresAt = denies.get(memoKey(k));
  return expiresAt !== undefined && expiresAt > now;
}

export function parkAsk(k: DenyMemoKey): void {
  const now = k.now ?? Date.now();
  purgeExpired(now);
  parked.set(memoKey(k), now + PARK_TTL_MS);
}

export function askParked(k: DenyMemoKey): boolean {
  const now = k.now ?? Date.now();
  const expiresAt = parked.get(memoKey(k));
  return expiresAt !== undefined && expiresAt > now;
}

export function resetDenyMemo(): void {
  denies.clear();
  parked.clear();
}
