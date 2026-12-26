import { DECLINE_LINES } from "./declineLines";
import type { AudienceState, DiscretionItem, GateOptions, GateResult, Mode } from "./types";

const CHILD_ONLY_BLOCKED = new Set(["household_child", "household_teen", "guest", "unknown"]);

export function isHeld(item: DiscretionItem, audience: AudienceState, mode: Mode, opts?: GateOptions): boolean {
  if (item.discretion === true) return true;
  // Not judged yet means held, unless it was told to Home.
  if ((item.discretion === null || item.discretion === undefined) && item.sourceKind !== "told") return true;
  if (opts?.hubSlow && item.sourceKind !== "told") return true;
  if (item.sensitive) return true;
  if (item.childDisclosure === "adult_only" && audience.listeners.some((l) => CHILD_ONLY_BLOCKED.has(l.class))) return true;
  if (item.offerWithheld && mode === "volunteer") return true;
  if (item.releaseAt) {
    const now = opts?.now ?? new Date();
    if (new Date(item.releaseAt).getTime() > now.getTime()) return true;
  }
  return false;
}

export function mayDisclose(item: DiscretionItem | null, audience: AudienceState, mode: Mode, opts?: GateOptions): GateResult {
  if (opts?.surface === "owner_log") {
    if (item && item.owner && audience.signedInPerson === item.owner) return { say: true, verdict: "say" };
    return { say: false, verdict: "hold" };
  }

  if (!item) {
    if (mode === "asked_by_owner") return { say: false, verdict: "decline", line: DECLINE_LINES[1] };
    if (mode === "asked_by_other") return { say: false, verdict: "decline", line: DECLINE_LINES[0] };
    return { say: false, verdict: "hold" };
  }

  if (isHeld(item, audience, mode, opts)) {
    if (mode === "volunteer") return { say: false, verdict: "hold" };
    if (mode === "asked_by_owner") return { say: false, verdict: "decline", line: DECLINE_LINES[1] };
    return { say: false, verdict: "decline", line: DECLINE_LINES[0] };
  }

  // A missing audience field reads as household, the stricter default.
  if (item.audience === "anyone") return { say: true, verdict: "say" };

  if ((audience.unaccounted ?? 0) > 0) return { say: false, verdict: "hold" };

  // No listener at all is treated as unknown, so nothing is said.
  if (audience.listeners.length === 0) {
    if (mode === "volunteer") return { say: false, verdict: "ask_private" };
    return { say: false, verdict: "hold" };
  }

  const allHousehold = audience.listeners.every((l) => l.class.startsWith("household_"));
  if (allHousehold) return { say: true, verdict: "say" };

  if (mode === "volunteer") return { say: false, verdict: "ask_private" };
  return { say: false, verdict: "hold" };
}