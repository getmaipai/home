// MAIL-ANALYZE-02 part A: the shared plan approval. A plan is identified by a
// hash over its full payload; an approval binds that hash plus opt-out ids.

import { createHash } from "node:crypto";

/** Sort object keys recursively so the JSON string does not depend on key order. Array order is kept. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** SHA-256 hex over the canonical JSON of {kind, items}. Same payload gives the same hash whatever the key order. */
export function planHash(kind: string, items: readonly object[]): string {
  const payload = JSON.stringify(canonical({ kind, items }));
  return createHash("sha256").update(payload).digest("hex");
}

/** An approval binds the hash of the exact plan and the item ids opted out of. */
export interface PlanApproval {
  hash: string;
  optOut: readonly string[];
}

/** Returns the items whose id is not in approval.optOut, in order. The hash covers all items, so opting out never changes it. */
export function approvedItems<T extends { id: string }>(
  kind: string,
  items: readonly T[],
  approval: PlanApproval,
): T[] {
  if (planHash(kind, items) !== approval.hash) {
    throw new Error("the plan changed since it was approved");
  }
  const ids = new Set(items.map((item) => item.id));
  for (const id of approval.optOut) {
    if (!ids.has(id)) {
      throw new Error("that item is not in the plan");
    }
  }
  const optOut = new Set(approval.optOut);
  return items.filter((item) => !optOut.has(item.id));
}
