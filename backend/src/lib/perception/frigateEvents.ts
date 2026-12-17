// PERCEPT-46 (docs/design/camera-alerts-2026-12-17.md): a Frigate event becomes at most one gated notice. Library only, nothing calls it yet.
// Before anything wires this up the following must be settled: how Frigate reports events into Home Assistant with recording and snapshots off,
// where an admin picks the cameras and the recipients, and how the away watch is turned on and off. State lives in memory in the instance and
// dies with it, so a restart forgets which cameras were busy. There is no database, no network call, no logging and no notify path here.

/** How long a camera must stay free of people before its next person event may alert again. */
const REPEAT_HOLD_MS = 10 * 60 * 1000;

/** The fixed wording for a person seen while the home is meant to be empty. Nothing else joins it. */
export const FRIGATE_NOTICE_TEXT = "A person was seen at home.";

/** What the caller hands in: whether the away watch is on, which cameras an admin added, and who an admin picked. */
export interface FrigateConfig {
  awayWatch: boolean;
  cameras: string[];
  recipients: Array<{ id: string; adult: boolean }>;
}

/** One event as Frigate reports it. Zones may only arrive on an update; an end event says its id is over. */
export interface FrigateEvent {
  type: "new" | "update" | "end";
  id: string;
  camera: string;
  label: string;
  zones?: string[];
}

interface CameraState {
  /** Person event ids still open on this camera. */
  open: Set<string>;
  /** When the last open person event ended, or null while one is open or none ever was. */
  clearSince: number | null;
  /** True once this visit has been told about. */
  told: boolean;
}

/** Build the notice maker. Each instance keeps its own camera state, so two instances never share a hold. */
export function createFrigateNotices() {
  // In-memory only: who is where is forgotten when the instance goes.
  const cameras = new Map<string, CameraState>();

  return {
    /** Turn one event into notices: one per adult recipient, or none. Gates: the away watch on, the camera added by an admin, the label is a
     * person, and at least one zone. One visit is told once; a new visit starts when the camera had no open person event for REPEAT_HOLD_MS. */
    observe(event: FrigateEvent, config: FrigateConfig, now: number): Array<{ to: string; text: string; at: number }> {
      let state = cameras.get(event.camera);
      if (!state) {
        state = { open: new Set(), clearSince: null, told: false };
        cameras.set(event.camera, state);
      }

      if (event.type === "end") {
        // Only the end of a person we were tracking clears the camera: a car leaving says nothing about people.
        if (state.open.delete(event.id) && state.open.size === 0) state.clearSince = now;
        return [];
      }

      if (event.label !== "person" || !config.cameras.includes(event.camera)) return [];
      if (state.open.size === 0 && state.clearSince !== null && now - state.clearSince >= REPEAT_HOLD_MS) state.told = false;
      state.open.add(event.id);
      state.clearSince = null;

      if (state.told || !config.awayWatch || !event.zones || event.zones.length === 0) return [];
      state.told = true;
      return config.recipients.filter((r) => r.adult).map((r) => ({ to: r.id, text: FRIGATE_NOTICE_TEXT, at: now }));
    },
  };
}
