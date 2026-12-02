// MODES-HOME-03: the Stack owns each feature's level (reduced, standard, boost or max) and any pin on it. Data only; nothing here draws.
// The routes forward to the Stack: one lists every record, one pins a level, one releases the pin.
import { requestJson } from "@/lib/api";

/** One feature's mode record as `/api/ai/stack/modes` answers it. */
export type FeatureLevel = "reduced" | "standard" | "boost" | "max";
export interface FeatureModeRow {
  feature: string;
  mode: "normal" | "max";
  target: "normal" | "max";
  state: "stable" | "switching" | "failed";
  held_by: string | null;
  grace_ms: number;
  /** When the current Max hold ends (epoch ms), or null while it runs. */
  releases_at: number | null;
  pinned: boolean;
  pin: { level: FeatureLevel; set_by: string; since: number } | null;
  level: FeatureLevel;
  levels: FeatureLevel[];
  /** False when the level is only saved: nothing applies it to this feature yet. */
  enforced: boolean;
  enforced_note: string | null;
  reason: string | null;
  max_available: boolean;
  max_unavailable_reason: string | null;
}

export const featureModesApi = {
  list: () => requestJson<{ modes: FeatureModeRow[] }>("/api/ai/stack/modes"),
  /** Pins a level. Max with `pinned` false is the automatic Max that ends by its idle time. */
  setLevel: (feature: string, level: FeatureLevel, pinned = true) => requestJson<FeatureModeRow>(`/api/ai/stack/modes/${encodeURIComponent(feature)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ level, pinned }) }),
  release: (feature: string) => requestJson<FeatureModeRow>(`/api/ai/stack/modes/${encodeURIComponent(feature)}`, { method: "DELETE" }),
};
