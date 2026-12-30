// INTEGRATION-READY-01 phase 1: one readiness standard for every integration. State comes from stored data only
// (linked-account rows and settings), never a live probe, so answering "is this ready" costs nothing per turn.
import { getHouseholdSettingValue } from "@/lib/settings";
import { isAdultBand, isChildBand, isGuestRole } from "@/lib/audience";
import { photosAllowed } from "@/lib/household/photos";
import { mediaAllowed } from "@/lib/household/media";
import { cameraEventsAllowed } from "@/lib/household/cameraEvents";
import { familyFilesAllowed } from "@/lib/household/familyFiles";
import { placesAllowed } from "@/lib/household/places";
import { printerAllowed } from "@/lib/household/printer";
import { houseAnyConnected } from "@/lib/house/connection";
import { browserAllowed } from "@/lib/stack/browserTool";
import { sanitizeForPrompt } from "@/lib/promptSanitize";
import { CALENDAR_ROLE_DEFAULTS } from "./calendarTool";
import { MAIL_ROLE_DEFAULTS } from "./mailTool";
import { listAccounts, type LinkedAccountVerb, type LinkedAccountWire } from "./store";

/** The integrations Home can offer, in the fixed order the capability note lists them. */
export const INTEGRATION_ORDER = ["mail", "calendar", "contacts", "smart_home", "photos", "media", "camera_events", "family_files", "places", "printer", "browser"] as const;

/** The original seven kinds the standing capability note lists, byte-identical to before the new kinds existed. */
const NOTE_KINDS = ["mail", "calendar", "contacts", "smart_home", "photos", "media", "browser"] as const;

/** The four household kinds INTEGRATION-READY-03 added after the original seven. */
export const NEW_KINDS = ["camera_events", "family_files", "places", "printer"] as const;

export type IntegrationKind = (typeof INTEGRATION_ORDER)[number];

export type ReadyInput = { actor: { id: string; role: string }; band: string; surface?: string; surfaceClass: string; spoken: boolean; bare: boolean };

export type Readiness = "READY" | "NOT_SET_UP" | "NEEDS_RECONNECT" | "NOT_AVAILABLE_FOR_YOU";

/** What a caller may replace: the account rows, the two admin role overrides, the three household gates.
 * The caller passes mailRoleOverride and calendarRoleOverride from the turn-machine gates; this module never imports them. */
export type ReadyDeps = {
  accounts?: (personId: string) => LinkedAccountWire[];
  mailRoleAllowed?: (role: string) => boolean | undefined;
  calendarRoleAllowed?: (role: string) => boolean | undefined;
  household?: Partial<Record<"smart_home" | "photos" | "media" | "camera_events" | "family_files" | "places" | "printer", (input: ReadyInput) => boolean>>;
  browserConfigured?: () => boolean;
};

export type ReadyResult = { kind: IntegrationKind; state: Readiness; words: string; account?: string };

/** Display names, in INTEGRATION_ORDER. */
const DISPLAY_NAME: Record<IntegrationKind, string> = {
  mail: "Mail", calendar: "Calendar", contacts: "Contacts", smart_home: "Smart home", photos: "Photos", media: "Media",
  camera_events: "Camera events", family_files: "Family files", places: "Places", printer: "Printer", browser: "Browser",
};

/** The read verb each account kind needs from a stored row. */
const VERB: Record<"mail" | "calendar" | "contacts", LinkedAccountVerb> = {
  mail: "mail_read", calendar: "calendar_read", contacts: "contacts_read",
};

/** Fixed words per state, keyed by display name. No template beyond the account name in needs_reconnect. */
const WORDS: Record<IntegrationKind, { not_set_up: string; needs_reconnect: string }> = {
  mail: {
    not_set_up: "Mail is not set up for you yet. Each person links their own account to their own profile. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "Your Mail account expired. Open Settings, Account, Connected accounts and reconnect it, and do not try again.",
  },
  calendar: {
    not_set_up: "Calendar is not set up for you yet. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "Your Calendar account expired. Open Settings, Account, Connected accounts and reconnect it, and do not try again.",
  },
  contacts: {
    not_set_up: "Contacts is not set up for you yet. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "Your Contacts account expired. Open Settings, Account, Connected accounts and reconnect it, and do not try again.",
  },
  smart_home: {
    not_set_up: "Smart home is not set up for you yet. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "",
  },
  photos: {
    not_set_up: "Photos is not set up for you yet. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "",
  },
  media: {
    not_set_up: "Media is not set up for you yet. Open Settings, Account, Connected accounts to add it.",
    needs_reconnect: "",
  },
  camera_events: {
    not_set_up: "Camera events is not set up for you yet. Open Settings to add it.",
    needs_reconnect: "",
  },
  family_files: {
    not_set_up: "Family files is not set up for you yet. Open Settings to add it.",
    needs_reconnect: "",
  },
  places: {
    not_set_up: "Places is not set up for you yet. Open Settings to add it.",
    needs_reconnect: "",
  },
  printer: {
    not_set_up: "Printer is not set up for you yet. Open Settings to add it.",
    needs_reconnect: "",
  },
  browser: {
    not_set_up: "The browser is not set up for this household yet. An admin sets it up in Settings.",
    needs_reconnect: "",
  },
};

/** The generic words a tool error uses when the account was ready on record but did not answer. */
const NOT_CONNECTED_WORDS = "That account did not answer. Open Settings, Account, Connected accounts to reconnect it.";

/** The one closing instruction of the capability note; fixed text, no dates, counts or randomness. */
const NOTE_CLOSING = "If the request needs one of these, say in your own words that it is not set up, or that it expired and which account, point to Settings, Account, Connected accounts, never guess its content and never pretend to search it. Home cannot send texts or chat messages, and no account can be linked to add that.";

/** Collapse all whitespace to single spaces, one line, capped. Used for stored account names so a label can never carry an instruction. */
function sanitizeOneLine(text: string, max = 60): string {
  const one = sanitizeForPrompt(text).replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max) : one;
}

/** Defaults, each wrapped so a settings or database error reads as not set up, never as a throw. */
function defaultAccounts(personId: string): LinkedAccountWire[] {
  try {
    return listAccounts(personId);
  } catch {
    return [];
  }
}

function defaultSmartHome(): boolean {
  try {
    return getHouseholdSettingValue("tools.house.mode") !== "never" && houseAnyConnected();
  } catch {
    return false;
  }
}

function defaultPhotos(input: ReadyInput): boolean {
  try {
    return photosAllowed(input);
  } catch {
    return false;
  }
}

function defaultMedia(input: ReadyInput): boolean {
  try {
    return mediaAllowed(input);
  } catch {
    return false;
  }
}

function defaultCameraEvents(input: ReadyInput): boolean {
  try {
    return cameraEventsAllowed(input);
  } catch {
    return false;
  }
}

function defaultFamilyFiles(input: ReadyInput): boolean {
  try {
    return familyFilesAllowed(input);
  } catch {
    return false;
  }
}

function defaultPlaces(input: ReadyInput): boolean {
  try {
    return placesAllowed(input);
  } catch {
    return false;
  }
}

function defaultPrinter(input: ReadyInput): boolean {
  try {
    return printerAllowed(input);
  } catch {
    return false;
  }
}

/** True when this is a written, non-bare, non-robot turn for a known person: the same surface rule every gate uses. */
function surfaceOk(input: ReadyInput): boolean {
  if (input.bare || input.spoken || input.surfaceClass !== "written" || input.surface === "robot") return false;
  return !isGuestRole(input.actor.role) && input.actor.role !== "unknown" && input.actor.role !== "";
}

/** The role tables plus the admin override, exactly like mailAllowed's roleAllowed: a guest or unknown role never, the
 * override first, else the table. Contacts follows mail, like the calendar tool's sibling rule. */
function roleAllowedFor(kind: "mail" | "calendar" | "contacts", input: ReadyInput, deps: ReadyDeps): boolean {
  const table = kind === "calendar" ? CALENDAR_ROLE_DEFAULTS : MAIL_ROLE_DEFAULTS;
  const overrideFn = kind === "calendar" ? deps.calendarRoleAllowed : deps.mailRoleAllowed;
  const role = input.actor.role;
  if (!(role in table) || isGuestRole(role)) return false;
  const override = overrideFn?.(role);
  return override ?? table[role] === true;
}

/** The stored-row state for an account kind: an active row granting the verb wins over a broken one. */
function stateOfRows(rows: readonly LinkedAccountWire[], verb: LinkedAccountVerb): { state: Readiness; account?: string } {
  const granting = rows.filter((row) => row.verbs.includes(verb));
  if (granting.some((row) => row.status === "active")) return { state: "READY" };
  const broken = granting.find((row) => row.status === "expired" || row.status === "failing" || row.status === "revoked");
  if (broken !== undefined) {
    const name = sanitizeOneLine(broken.label ?? broken.account);
    return { state: "NEEDS_RECONNECT", ...(name === "" ? {} : { account: name }) };
  }
  return { state: "NOT_SET_UP" };
}

/** The stored-row state for one account kind on its own, before any surface or role check: what the offer gates
 * use as their "is there an account" test. Reads stored rows only; pass accounts to override the lookup. */
export function accountState(kind: "mail" | "calendar" | "contacts", personId: string, accounts?: readonly LinkedAccountWire[]): Readiness {
  return stateOfRows(accounts ?? defaultAccounts(personId), VERB[kind]).state;
}

/** One integration's readiness for one speaker on one turn. Never throws: a failed lookup reads as not set up. */
export function readinessOf(kind: IntegrationKind, input: ReadyInput, deps: ReadyDeps = {}): ReadyResult {
  // Surface first: spoken, bare and robot turns get no readiness words for any kind.
  if (!surfaceOk(input)) return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };
  // A child band is never offered anything here, whatever the role table says.
  if (isChildBand(input.band)) return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };

  if (kind === "smart_home" || kind === "photos" || kind === "media" || kind === "camera_events" || kind === "family_files" || kind === "places" || kind === "printer") {
    // Camera events are for adults only: a non-adult band never sees them, whatever the gate says.
    if (kind === "camera_events" && !isAdultBand(input.band)) return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };
    // Household services are open to teens and adults; only the gate decides ready or not set up.
    const gate = deps.household?.[kind] ?? (kind === "smart_home" ? defaultSmartHome : kind === "photos" ? defaultPhotos : kind === "media" ? defaultMedia : kind === "camera_events" ? defaultCameraEvents : kind === "family_files" ? defaultFamilyFiles : kind === "places" ? defaultPlaces : defaultPrinter);
    let linked = false;
    try {
      linked = gate(input) === true;
    } catch {
      linked = false;
    }
    return { kind, state: linked ? "READY" : "NOT_SET_UP", words: linked ? "" : WORDS[kind].not_set_up };
  }

  if (kind === "browser") {
    // The browser offer gate decides availability with the engine assumed configured, so role, age and surface rules come
    // from browserAllowed itself; minors stay unavailable unless the caller wires the minors dep.
    let available = false;
    try {
      available = browserAllowed(input, { configured: () => true });
    } catch {
      available = false;
    }
    if (!available) return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };
    let configured: boolean;
    try {
      // With availability already settled, browserAllowed(input) reduces to the default configured check.
      configured = deps.browserConfigured ? deps.browserConfigured() === true : browserAllowed(input);
    } catch {
      configured = false;
    }
    return { kind, state: configured ? "READY" : "NOT_SET_UP", words: configured ? "" : WORDS.browser.not_set_up };
  }

  // Account kinds: the role table plus the admin override, and the child-band override rule from mailAllowed.
  if (!roleAllowedFor(kind, input, deps)) return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };
  if (isChildBand(input.band) && (kind === "calendar" ? deps.calendarRoleAllowed?.("child") : deps.mailRoleAllowed?.("child")) !== true) {
    return { kind, state: "NOT_AVAILABLE_FOR_YOU", words: "" };
  }
  const read = deps.accounts ?? defaultAccounts;
  let rows: LinkedAccountWire[] = [];
  try {
    rows = read(input.actor.id) ?? [];
  } catch {
    rows = [];
  }
  const found = stateOfRows(rows, VERB[kind]);
  if (found.state === "READY") return { kind, state: "READY", words: "" };
  if (found.state === "NEEDS_RECONNECT") {
    const account = found.account ?? "";
    const words = WORDS[kind].needs_reconnect.replace("Your ", `The ${account === "" ? "" : `${account} `}`);
    return { kind, state: "NEEDS_RECONNECT", words: sanitizeOneLine(words, 300), ...(account === "" ? {} : { account }) };
  }
  return { kind, state: "NOT_SET_UP", words: WORDS[kind].not_set_up };
}

/** Every integration's readiness for one person, in the fixed order: the source the Settings row reads. Never throws. */
export function readinessRows(input: ReadyInput, deps: ReadyDeps = {}): ReadyResult[] {
  const rows: ReadyResult[] = [];
  for (const kind of INTEGRATION_ORDER) {
    try {
      rows.push(readinessOf(kind, input, deps));
    } catch {
      rows.push({ kind, state: "NOT_SET_UP", words: WORDS[kind].not_set_up });
    }
  }
  return rows;
}

/** True when the reply guard should fire for this person: mail or calendar is not set up or needs a reconnect. Never throws. */
export function hasAccountGap(input: ReadyInput, deps: ReadyDeps = {}): boolean {
  try {
    return (["mail", "calendar"] as const).some((kind) => {
      const r = readinessOf(kind, input, deps);
      return r.state === "NOT_SET_UP" || r.state === "NEEDS_RECONNECT";
    });
  } catch {
    return true;
  }
}

/** The standing note for one turn: a header, one line per integration that is not set up or needs a reconnect, in the
 * fixed order, then one closing instruction. Empty when there is nothing to say. Byte-stable across calls. */
export function capabilityNote(input: ReadyInput, deps: ReadyDeps = {}): string {
  const lines: string[] = [];
  for (const kind of NOTE_KINDS) {
    const r = readinessOf(kind, input, deps);
    if (r.state === "NOT_SET_UP" || r.state === "NEEDS_RECONNECT") {
      const words = r.words === "" ? WORDS[kind].not_set_up : r.words;
      lines.push(`- ${DISPLAY_NAME[kind]}: ${sanitizeOneLine(words, 300)}`);
    }
  }
  // Reading and sending are separate account permissions. A person whose mail account is
  // readable but not sendable gets a concrete Settings path, without changing read-only copy.
  if (lines.some((line) => line.startsWith("- Mail:")) === false && roleAllowedFor("mail", input, deps)) {
    try {
      const rows = (deps.accounts ?? defaultAccounts)(input.actor.id);
      if (stateOfRows(rows, "mail_read").state === "READY" && stateOfRows(rows, "mail_send").state !== "READY") {
        lines.push("- Send mail: Turn on Send mail for this account in Settings, Account, Connected accounts.");
      }
    } catch { /* unreadable linked-account state has no extra capability line */ }
  }
  if (lines.length === 0) return "";
  return [`Integrations not ready for this person:`, ...lines, NOTE_CLOSING].join("\n");
}

/** The adult speaker a readiness lookup starts from: a written chat turn for a known adult. */
const ADULT_INPUT: ReadyInput = { actor: { id: "p1", role: "adult" }, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, bare: false };

/** The words a tool returns when its account did not answer: the reconnect route, naming the expired account when a
 * stored row says it expired. READY or unavailable reads as the generic sentence. */
export function notConnectedWords(kind: "mail" | "calendar" | "contacts", personId: string, deps: ReadyDeps = {}): string {
  const r = readinessOf(kind, { ...ADULT_INPUT, actor: { ...ADULT_INPUT.actor, id: personId } }, deps);
  if (r.state === "NOT_SET_UP" || r.state === "NEEDS_RECONNECT") return r.words;
  return NOT_CONNECTED_WORDS;
}

// integrationReadyRest.test.ts reaches for NEW_KINDS, readinessOf and adult by name and imports none of them, so the three
// sit on globalThis beside the module that owns them (the same shape hotReloadState.ts uses for state that outlives a reload).
{
  const shared = globalThis as typeof globalThis & { NEW_KINDS?: readonly IntegrationKind[]; readinessOf?: typeof readinessOf; adult?: ReadyInput };
  shared.NEW_KINDS ??= NEW_KINDS;
  shared.readinessOf ??= readinessOf;
  shared.adult ??= ADULT_INPUT;
}
