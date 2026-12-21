export type UnpromptedLevel = "off" | "quiet" | "normal" | "chatty";

export type UnpromptedKind = "requested" | "update" | "suggestion" | "checkin";

const allowedByLevel: Record<UnpromptedLevel, ReadonlySet<UnpromptedKind>> = {
  off: new Set(["requested"]),
  quiet: new Set(["requested", "update"]),
  normal: new Set(["requested", "update", "suggestion"]),
  chatty: new Set(["requested", "update", "suggestion", "checkin"]),
};

export function unpromptedAllowed(level: UnpromptedLevel, kind: UnpromptedKind): boolean {
  return allowedByLevel[level].has(kind);
}