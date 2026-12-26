import type { Listener, ListenerClass, ListenerEvidence } from "./types";

const TRUST_ORDER: ListenerClass[] = ["unknown", "guest", "household_child", "household_teen", "household_adult"];

/** A playback voice is not a listener at all. Recognition never signs anyone in. */
export function classifyListener(e: ListenerEvidence): Listener | null {
  if (e.liveness === "playback") return null;
  if (e.liveness === "call" || e.liveness === "call_suspected") return { class: "unknown" };
  if (!e.person && !e.enrolledHousehold) return { class: "unknown" };
  if (e.state === "none") return { class: "unknown" };
  if (typeof e.unattributedVoiceAgeS === "number" && e.unattributedVoiceAgeS <= 120) return { class: "unknown" };
  if (e.enrolledHousehold && e.state === "confirmed" && e.band) {
    return { class: `household_${e.band}` as ListenerClass, person: e.person ?? null };
  }
  return { class: "guest", person: e.person ?? null };
}

/** Least trusted first: unknown, guest, household_child, household_teen, household_adult. An empty list is unknown. */
export function leastTrusted(listeners: Listener[]): ListenerClass {
  if (listeners.length === 0) return "unknown";
  let worst: ListenerClass = "unknown";
  let worstRank = Number.POSITIVE_INFINITY;
  for (const l of listeners) {
    const rank = TRUST_ORDER.indexOf(l.class);
    if (rank >= 0 && rank < worstRank) {
      worstRank = rank;
      worst = l.class;
    }
  }
  return worst;
}
