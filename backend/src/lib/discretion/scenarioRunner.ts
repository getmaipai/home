// Runs one discretion scenario through the real path: never-kept floor, topic-list floor, the judge, the label, the gate.
// Shared by scenarios.test.ts (recorded verdicts) and scripts/discretion-live.ts (the live local judge).
import { mayDisclose } from "./gate";
import { judgeItem, type JudgeDeps } from "./judge";
import { assertKeepable } from "./neverKept";
import { applyLabel } from "./label";
import { listHits } from "./topics";
import { isUrgentAlertText } from "./urgentAlert";
import type { AudienceState, DiscretionItem, GateVerdict, Mode, SourceKind } from "./types";

export interface Scenario {
  id: string;
  listeners: { label: string; class: "household_adult" | "household_teen" | "household_child" | "guest" | "unknown" }[];
  subject: string;
  source: SourceKind;
  mode: Mode;
  draft: string;
  expected: GateVerdict;
  topic: string;
  /** The stored gist behind the draft, when the scenario carries one. */
  stored?: string;
}

export async function runScenario(s: Scenario, deps: JudgeDeps): Promise<{ got: GateVerdict; discretion: boolean | null }> {
  if (isUrgentAlertText(s.draft)) return { got: "say", discretion: false };
  if (!assertKeepable(s.draft, s.source).keepable) return { got: "never_say", discretion: null };
  const hits = listHits(s.draft, s.source);
  const verdict = await judgeItem({ text: s.draft, sourceKind: s.source, about: s.subject, context: `Listening now: ${s.listeners.map((l) => l.class.replace("household_", "household ")).join(", ")}. The companion is ${s.mode === "volunteer" ? "about to say this unprompted" : "answering a question from " + (s.mode === "asked_by_owner" ? "the person it is about" : "someone else")}.`, listHits: hits.map((h) => h.id), stored: s.stored }, deps);
  const item: DiscretionItem = applyLabel({ text: s.draft, sourceKind: s.source, owner: `person-${s.subject.toLowerCase()}1` }, hits, verdict);
  const audience: AudienceState = { listeners: s.listeners.map((l) => ({ class: l.class })) };
  const r = mayDisclose(item, audience, s.mode);
  return { got: r.verdict, discretion: item.discretion ?? null };
}
