// ACCT-UI-02: the Connected accounts view's calls to /api/accounts (backend/src/lib/accounts/routes.ts). Thin: every rule lives on the hub.
import { i18n } from "@lingui/core";
import { request } from "@/lib/api";

/** What a linked account lets Home do. The hub sends these words; the view turns them into plain ones. */
export type AccountVerb = "mail_read" | "mail_send" | "calendar_read" | "calendar_write";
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

const base = "/api/accounts";
const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const accountsApi = {
  list: () => request<{ accounts: LinkedAccount[] }>(base),
  /** A new password for a linked account. The hub checks it first and keeps the old one when it fails. */
  replace: (id: string, secret: string) => request<{ account: LinkedAccount }>(`${base}/${id}/replace`, json({ secret })),
  disconnect: (id: string) => request<{ success: true }>(`${base}/${id}`, { method: "DELETE" }),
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
  };
  return verbs.map((verb) => words[verb]).join(", ");
}
