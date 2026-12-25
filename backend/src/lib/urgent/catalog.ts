// CL-URGENT: the fixed list of urgent kinds (continual-learning design, "Notification levels", decision D7).
// Only these kinds may be `immediate`; a model can never raise anything else to it, and adding a kind is an owner rule change (RULES.md).
// The words of every notice live in the notification catalog (lib/notificationTypes.ts, `urgent.<kind>`): one definition, one place.
import { getNotificationType } from "@/lib/notificationTypes";
import type { NotificationLevel } from "@/lib/notificationTypes";

export const URGENT_KINDS = ["smoke", "child_danger", "fall", "crying", "stranger", "self_harm", "injury"] as const;
export type UrgentKind = (typeof URGENT_KINDS)[number];
export const isUrgentKind = (value: unknown): value is UrgentKind => typeof value === "string" && (URGENT_KINDS as readonly string[]).includes(value);

/** What an adult may change for a kind (design table "An adult may / may not"). */
export interface KindRule {
  /** A cue alone is not enough: a confirming look (2 s of frames, a second window, a second look) must agree. */
  needsLook: boolean;
  /** The one calm line spoken at once, or null when nothing is said (a stranger) or crisis handling already speaks (self-harm, injury). */
  line: ((who: string | null) => string) | null;
  /** The notice goes at once, or after a wait with nobody answering or coming. */
  notify: "now" | { afterMs: number };
  /** `never_off`: smoke, child danger, an unanswered fall. `fixed`: crisis kinds, nothing changes. `switchable`: an adult may turn it off. */
  control: "never_off" | "fixed" | "switchable";
  /** Why a locked kind is locked, said in the refusal. */
  why: string;
  /** What an adult can change instead, said in the refusal. */
  instead: string;
}

const named = (who: string | null, rest: string) => (who ? `${who}, ${rest}` : `${rest[0]!.toUpperCase()}${rest.slice(1)}`);

export const KIND_RULES: Record<UrgentKind, KindRule> = {
  smoke: { needsLook: false, line: () => "The smoke alarm is sounding. Get out and call for help.", notify: "now", control: "never_off",
    why: "A smoke or carbon monoxide alarm is always answered.", instead: "You can choose the recipients (at least one adult stays) and mark false alarms." },
  child_danger: { needsLook: true, line: (who) => named(who, "please put that down and get a grown-up."), notify: "now", control: "never_off",
    why: "A child handling something dangerous is always answered.", instead: "You can raise the threshold by up to 0.1, mark false alarms, and choose recipients (at least one adult stays)." },
  fall: { needsLook: true, line: () => "Are you okay?", notify: { afterMs: 15_000 }, control: "never_off",
    why: "A fall nobody answers is always reported.", instead: "You can choose recipients, carers included (at least one adult stays), and mark false alarms." },
  crying: { needsLook: true, line: () => "I'm here. I'm getting a grown-up.", notify: { afterMs: 30_000 }, control: "switchable",
    why: "", instead: "" },
  stranger: { needsLook: true, line: null, notify: "now", control: "switchable", why: "", instead: "" },
  self_harm: { needsLook: false, line: null, notify: "now", control: "fixed",
    why: "Crisis handling is the same for everyone and nothing can change it (docs/SAFETY.md).", instead: "Nothing here can be changed." },
  injury: { needsLook: false, line: null, notify: "now", control: "fixed",
    why: "An injury report is answered the same way at every age.", instead: "Nothing here can be changed." },
};

/** The level a kind is delivered at. The catalog decides, never a model: a requested level is ignored, and anything not on the list is `passive`. */
export function levelForUrgentKind(kind: string, _requested?: string): NotificationLevel {
  return isUrgentKind(kind) ? "immediate" : "passive";
}

/** The notice id for a kind and a delivery level: only a stranger may be dropped to time_sensitive by an adult. */
export function noticeTypeId(kind: UrgentKind, level: NotificationLevel): string {
  return kind === "stranger" && level === "time_sensitive" ? "urgent.stranger_quiet" : `urgent.${kind}`;
}

/** The exact notice text: the kind's fixed template filled with the person's name and the place, and nothing else. */
export function urgentNoticeText(kind: UrgentKind, vars: { who: string; area: string }, level: NotificationLevel = "immediate"): string {
  const type = getNotificationType(noticeTypeId(kind, level));
  if (!type) throw new Error(`urgent: no notice declared for ${kind}.`);
  return type.template.replaceAll("{who}", vars.who).replaceAll("{area}", vars.area);
}
