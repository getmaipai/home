/** PRESET-01: the one place that lists mail/calendar server presets.
 * iCloud and Google re-use the existing adapter constants; Fastmail is
 * defined here (password auth, app password, no self-serve OAuth). The
 * "other server" preset is admin-defined: a normalized value stored under
 * OTHER_SERVER_KEY in household settings, validated so only implicit-TLS
 * IMAP and implicit-TLS or STARTTLS SMTP hosts are accepted. Error messages
 * are the kind only: never the input, never a secret. */

import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { ICLOUD_CALDAV_PRESET, type CaldavPreset } from "./caldav";
import { GOOGLE_CALDAV_PRESET, GOOGLE_IMAP_PRESET, GOOGLE_SMTP_PRESET } from "./google";
import { ICLOUD_PRESET, ICLOUD_SMTP_PRESET, type ImapPreset, type SmtpPreset } from "./imap";

export type PresetKind = "icloud" | "fastmail" | "google" | "other";

export interface ResolvedPreset {
  imap: ImapPreset;
  smtp: SmtpPreset;
  caldav: CaldavPreset | null;
  auth: "password" | "oauth";
}

/** Fastmail: implicit TLS on both ends, the server keeps its own Sent copy
 * off, so Home appends to "Sent". Auth is an app password. */
export const FASTMAIL_IMAP_PRESET: ImapPreset = {
  host: "imap.fastmail.com",
  port: 993,
  secure: true,
};

export const FASTMAIL_SMTP_PRESET: SmtpPreset = {
  host: "smtp.fastmail.com",
  port: 465,
  secure: true,
  smtpSavesSent: false,
  sentFolder: "Sent",
};

export const FASTMAIL_CALDAV_PRESET: CaldavPreset = {
  serverUrl: "https://caldav.fastmail.com/dav/",
};

/** Household settings key holding the admin-defined other-server value. */
export const OTHER_SERVER_KEY = "integrations.other_server";

/** Where the other-server value is read and written. Tests inject an
 * in-memory store; the default is the household settings table. */
export interface PresetStore {
  read(): unknown;
  write(value: unknown): void;
}

export class PresetError extends Error {
  kind: "forbidden" | "plain_text" | "invalid_host" | "invalid_url" | "not_configured";

  constructor(kind: PresetError["kind"]) {
    // The message is the kind only: never echo input.
    super(kind);
    this.name = "PresetError";
    this.kind = kind;
  }
}

/** The default store. The key may be unregistered: a read then returns
 * undefined and a write fails ok:false, which is not_configured. */
export const defaultStore: PresetStore = {
  read: () => getHouseholdSettingValue(OTHER_SERVER_KEY),
  write: (value) => {
    const result = setHouseholdSettingValue(OTHER_SERVER_KEY, value);
    if (!result.ok) throw new PresetError("not_configured");
  },
};

/** A plain hostname: letters, digits, dots, hyphens. No scheme, slash,
 * colon or space, and no IPv4 literal. */
const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function checkHost(value: unknown): string {
  if (typeof value !== "string") throw new PresetError("invalid_host");
  const host = value.trim().toLowerCase();
  if (!host || IPV4_RE.test(host) || !HOSTNAME_RE.test(host)) {
    throw new PresetError("invalid_host");
  }
  return host;
}

/** Ports outside the implicit-TLS/STARTTLS allowlist are refused as plain text. */
function checkImapPort(value: unknown): number {
  if (value === 993) return 993;
  throw new PresetError("plain_text");
}

function checkSmtpPort(value: unknown): number {
  if (value === 465 || value === 587) return value;
  throw new PresetError("plain_text");
}

export interface OtherServerValue {
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  caldavUrl?: string;
}

/** Validate and normalize an admin-supplied other-server value. Throws
 * PresetError; never echoes the input back in the message. */
export function validateOtherServer(input: unknown): OtherServerValue {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new PresetError("invalid_host");
  }
  const raw = input as Record<string, unknown>;
  // An explicit tls: false asks for a plaintext connection.
  if (raw.tls === false) throw new PresetError("plain_text");
  const imapHost = checkHost(raw.imapHost);
  const imapPort = checkImapPort(raw.imapPort);
  const smtpHost = checkHost(raw.smtpHost);
  const smtpPort = checkSmtpPort(raw.smtpPort);
  const value: OtherServerValue = { imapHost, imapPort, smtpHost, smtpPort };
  if (raw.caldavUrl !== undefined && raw.caldavUrl !== null) {
    if (typeof raw.caldavUrl !== "string") throw new PresetError("invalid_url");
    let url: URL;
    try {
      url = new URL(raw.caldavUrl);
    } catch {
      throw new PresetError("invalid_url");
    }
    if (url.protocol !== "https:") throw new PresetError("invalid_url");
    value.caldavUrl = raw.caldavUrl;
  }
  return value;
}

/** Only an owner or admin may define the household's other server. The role
 * is checked before any reading of input. */
export function setOtherServerPreset(
  actor: { role: string },
  input: unknown,
  store: PresetStore = defaultStore,
): void {
  if (actor.role !== "owner" && actor.role !== "admin") {
    throw new PresetError("forbidden");
  }
  const normalized = validateOtherServer(input);
  store.write(normalized);
}

/** Resolve a preset kind to concrete adapter presets. "other" rebuilds from
 * the stored value (re-validated); null when absent or invalid. */
export function resolvePreset(kind: PresetKind, store: PresetStore = defaultStore): ResolvedPreset | null {
  if (kind === "icloud") {
    return { imap: ICLOUD_PRESET, smtp: ICLOUD_SMTP_PRESET, caldav: ICLOUD_CALDAV_PRESET, auth: "password" };
  }
  if (kind === "fastmail") {
    return { imap: FASTMAIL_IMAP_PRESET, smtp: FASTMAIL_SMTP_PRESET, caldav: FASTMAIL_CALDAV_PRESET, auth: "password" };
  }
  if (kind === "google") {
    return { imap: GOOGLE_IMAP_PRESET, smtp: GOOGLE_SMTP_PRESET, caldav: GOOGLE_CALDAV_PRESET, auth: "oauth" };
  }
  const stored = store.read();
  let value: OtherServerValue;
  try {
    value = validateOtherServer(stored);
  } catch {
    return null;
  }
  return {
    imap: { host: value.imapHost, port: value.imapPort, secure: true },
    smtp: {
      host: value.smtpHost,
      port: value.smtpPort,
      secure: value.smtpPort === 465,
      smtpSavesSent: false,
      sentFolder: "Sent",
    },
    caldav: value.caldavUrl !== undefined ? { serverUrl: value.caldavUrl } : null,
    auth: "password",
  };
}
