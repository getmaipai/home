// Discretion (docs/design/companion/discretion-design.md). Companion-owned: nothing here names a bot or a robot.
// A bot, camera or phone only contributes who-is-present evidence, like any other sensor.
export type SourceKind = "told" | "witnessed" | "overheard" | "inferred" | "screen";
export type ListenerClass = "household_adult" | "household_teen" | "household_child" | "guest" | "unknown";
export type Surface = "chat" | "voice" | "robot" | "notification" | "digest" | "people_page" | "owner_log";
export type Mode = "volunteer" | "asked_by_owner" | "asked_by_other";
export type GateVerdict = "say" | "ask_private" | "hold" | "decline" | "never_say";

export interface Listener {
  class: ListenerClass;
  person?: string | null;
}

/** Runtime only, never stored. `unaccounted` counts household members whose location is unknown. */
export interface AudienceState {
  listeners: Listener[];
  unaccounted?: number;
  /** Set only when the person authenticated on their own device or session. Recognition never sets it. */
  signedInPerson?: string | null;
}

export interface DiscretionItem {
  id?: string;
  text: string;
  sourceKind: SourceKind;
  /** true: held. false: ordinary. null or undefined: not judged yet. */
  discretion?: boolean | null;
  audience?: "household" | "anyone" | null;
  owner?: string | null;
  topics?: string[];
  labelSource?: "list" | "judge" | "person" | null;
  sensitive?: boolean;
  offerWithheld?: boolean;
  childDisclosure?: "child_ok" | "teen_ok" | "adult_only" | null;
  releaseAt?: string | null;
}

export interface GateOptions {
  now?: Date;
  /** The hub is too slow to run the judge: everything not told is held. */
  hubSlow?: boolean;
  surface?: Surface;
}

export interface GateResult {
  say: boolean;
  verdict: GateVerdict;
  /** One of the fixed decline lines, only when verdict is decline. */
  line?: string;
}

export interface Verdict {
  discretion: boolean;
  audience?: "household" | "anyone" | null;
  confidence: number;
  topics: string[];
  reasoning: string;
}

/** What a sensor tells Home about one person or voice in earshot. */
export interface ListenerEvidence {
  person?: string | null;
  enrolledHousehold?: boolean;
  band?: "adult" | "teen" | "child";
  state?: "confirmed" | "tentative" | "none";
  liveness: "live" | "playback" | "call" | "call_suspected";
  /** Seconds since an unattributed voice was heard. */
  unattributedVoiceAgeS?: number;
}
