// ACCT-UI-02: the Connected accounts view's calls to /api/accounts (backend/src/lib/accounts/routes.ts). Thin: every rule lives on the hub.
import { i18n } from "@lingui/core";
import { request } from "@/lib/api";

/** What a linked account lets Home do. The hub sends these words; the view turns them into plain ones. */
export type AccountVerb = "mail_read" | "mail_send" | "calendar_read" | "calendar_write" | "contacts_read" | "contacts_write";
/** How the hub's last check went. "revoked" rows stay hidden from the list. */
export type AccountStatus = "active" | "failing" | "expired" | "revoked";

/** One of the signed-in person's own mail or calendar accounts. No secret ever comes back from the hub. */
export interface LinkedAccount {
  id: string;
  person_id: string;
  provider: string;
  account: string;
  label?: string;
  auth: "password" | "oauth";
  verbs: AccountVerb[];
  granted_scopes: string[];
  status: AccountStatus;
  expires_at: string | null;
  last_checked_at: string | null;
  provenance: string;
  hlc: string;
}

/** The providers Home can link an account with. Anything else is a plain mail server. */
export type ProviderId = "icloud" | "imap" | "google" | "microsoft";
/** What the link form needs to know about a provider before the person types anything. */
export interface ProviderInfo {
  name: string;
  auth: "password" | "oauth";
  steps: string[];
}

/** One integration's readiness row, as the hub words it. `words` is the sentence Home repeats in chat. */
export type ReadinessRow = { kind: string; state: "READY" | "NOT_SET_UP" | "NEEDS_RECONNECT" | "NOT_AVAILABLE_FOR_YOU"; words: string; account?: string };

const base = "/api/accounts";
const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const accountsApi = {
  list: () => request<{ accounts: LinkedAccount[] }>(base),
  /** Every connection Home knows about, with its state and the words Home uses in chat. */
  readiness: () => request<{ rows: ReadinessRow[] }>(`${base}/readiness`),
  /** A new password for a linked account. The hub checks it first and keeps the old one when it fails. */
  replace: (id: string, secret: string) => request<{ account: LinkedAccount }>(`${base}/${id}/replace`, json({ secret })),
  /** Change the verbs Home may use for a linked account. */
  setVerbs: (id: string, verbs: AccountVerb[]) => request<{ account: LinkedAccount }>(`${base}/${id}`, { method: "PATCH", body: JSON.stringify({ verbs }) }),
  disconnect: (id: string) => request<{ success: true }>(`${base}/${id}`, { method: "DELETE" }),
  /** Link a new account. Password providers send the secret here; oauth providers use the start routes below. */
  link: (input: { provider: ProviderId; account: string; label?: string; secret: string; verbs: AccountVerb[] }) =>
    request<{ account: LinkedAccount }>(base, json(input)),
  /** Start a browser sign-in. Open the returned url, then watch for the hub to send the account back. */
  oauthStart: (input: { provider: "google"; account: string; label?: string; verbs: AccountVerb[] }) =>
    request<{ url: string; state: string }>(`${base}/oauth/start`, json(input)),
  /** Start a device sign-in: show the user code, send the person to the verification uri, then poll. */
  deviceStart: (input: { account: string; label?: string; verbs: AccountVerb[] }) =>
    request<{ handle: string; userCode: string; verificationUri: string; expiresAt: string }>(`${base}/oauth/device/start`, json(input)),
  /** Ask the hub whether the device sign-in finished yet. Poll until the status turns to "linked". */
  devicePoll: (handle: string) =>
    request<{ status: "pending" } | { status: "linked"; account: LinkedAccount }>(`${base}/oauth/device/poll`, json({ handle })),
};

/** The provider's name written the way its own site writes it. Anything unknown is a plain mail server. */
export function providerName(provider: string): string {
  const names: Record<string, string> = {
    icloud: i18n._({ id: "iCloud", message: "iCloud" }),
    google: i18n._({ id: "Google", message: "Google" }),
    microsoft: i18n._({ id: "Microsoft", message: "Microsoft" }),
    fastmail: i18n._({ id: "Fastmail", message: "Fastmail" }),
  };
  return names[provider] ?? i18n._({ id: "Other mail server", message: "Other mail server" });
}

/** Plain data only: names and steps are translated by providerInfo(), because catalogs load later than this module. */
export const PROVIDERS: Record<ProviderId, Pick<ProviderInfo, "auth"> & { steps: string[] }> = {
  icloud: { auth: "password", steps: [] },
  imap: { auth: "password", steps: [] },
  google: { auth: "oauth", steps: [] },
  microsoft: { auth: "oauth", steps: [] },
};

/** The provider as the link form shows it: its name and its setup steps, in the person's language. */
export function providerInfo(id: ProviderId): ProviderInfo {
  const names: Record<ProviderId, string> = {
    icloud: i18n._({ id: "iCloud", message: "iCloud" }),
    imap: i18n._({ id: "Other mail server", message: "Other mail server" }),
    google: i18n._({ id: "Google", message: "Google" }),
    microsoft: i18n._({ id: "Microsoft", message: "Microsoft" }),
  };
  const steps: Record<ProviderId, string[]> = {
    icloud: [
      i18n._({ id: "Sign in at account.apple.com.", message: "Sign in at account.apple.com." }),
      i18n._({ id: "Open Sign-In and Security, then App-Specific Passwords.", message: "Open Sign-In and Security, then App-Specific Passwords." }),
      i18n._({ id: "Make a new password named MaiPai.", message: "Make a new password named MaiPai." }),
      i18n._({ id: "Paste it here. It looks like abcd-efgh-ijkl-mnop. Do not use your Apple Account password.", message: "Paste it here. It looks like abcd-efgh-ijkl-mnop. Do not use your Apple Account password." }),
    ],
    imap: [i18n._({ id: "Use an app password if your provider has one.", message: "Use an app password if your provider has one." })],
    google: [],
    microsoft: [],
  };
  return { name: names[id], auth: PROVIDERS[id].auth, steps: steps[id] };
}

/** The badge's word for the account's state, in the person's language. */
export function statusLine(status: AccountStatus): string {
  const lines: Record<AccountStatus, string> = {
    active: i18n._({ id: "Connected", message: "Connected" }),
    failing: i18n._({ id: "Sign-in failed", message: "Sign-in failed" }),
    expired: i18n._({ id: "Sign-in expired", message: "Sign-in expired" }),
    revoked: i18n._({ id: "Disconnected", message: "Disconnected" }),
  };
  return lines[status];
}

/** The verbs in plain words, so the row says what Home may actually do. */
export function verbWords(verbs: AccountVerb[]): string {
  const words: Record<AccountVerb, string> = {
    mail_read: i18n._({ id: "Read mail", message: "Read mail" }),
    mail_send: i18n._({ id: "Send mail", message: "Send mail" }),
    calendar_read: i18n._({ id: "Read calendar", message: "Read calendar" }),
    calendar_write: i18n._({ id: "Change calendar", message: "Change calendar" }),
    contacts_read: i18n._({ id: "Read contacts", message: "Read contacts" }),
    contacts_write: i18n._({ id: "Change contacts", message: "Change contacts" }),
  };
  return verbs.map((verb) => words[verb]).join(", ");
}
