// MODES-HOME-03: the Stack owns each feature's mode (normal or max). Data only; nothing here draws.
// The routes forward to the Stack: one lists every record, one asks for Max, one releases it.
import { requestJson } from "@/lib/api";

/** One feature's mode record as `/api/ai/stack/modes` answers it. */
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
  reason: string | null;
  max_available: boolean;
  max_unavailable_reason: string | null;
}

export const featureModesApi = {
  list: () => requestJson<{ modes: FeatureModeRow[] }>("/api/ai/stack/modes"),
  setMax: (feature: string) => requestJson<FeatureModeRow>(`/api/ai/stack/modes/${encodeURIComponent(feature)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "max" }) }),
  release: (feature: string) => requestJson<FeatureModeRow>(`/api/ai/stack/modes/${encodeURIComponent(feature)}`, { method: "DELETE" }),
};
