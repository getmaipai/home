// ACCT-UI-02: one privacy row per linked mail/calendar provider. The
// privacy page answers "what leaves the house" in plain words, so a
// person who linked an account sees a row for it there, styled like the
// Uptime Kuma row in lib/privacy.ts: one row, destination, when, what,
// who, optIn, retention, direction. Rows are per provider, never per
// account: no account name or address ever appears in a row, so the
// table cannot leak who is in the household. Revoked accounts drop out
// (the same live test store.ts uses: revokedAt null and status not
// "revoked").
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts } from "@/db/schema";
import type { PrivacyConnection } from "@/wire";

/** The named providers, in the fixed order the page shows them. Any
 * other provider value (imap, other, a host name someone typed) joins
 * the single combined "your own mail server" row at the end. */
const NAMED_PROVIDERS = ["icloud", "google", "microsoft", "fastmail"] as const;

/** The shared sentence every row's `when` uses: Home only reaches out
 * inside these moments, which is the whole promise. */
const WHEN = "when someone asks Home about their mail or calendar, and when you send or change something they allowed. With Reply alerts on, Home also looks at the headers of new mail every 15 minutes, and with Morning note on it reads recent mail and the calendar once a day";

/** One row's fixed text, keyed by provider (or "other" for the
 * combined row). Grade-6 words, American spelling, no em dashes, and no
 * account names or addresses anywhere: a reader learns what leaves the
 * house, not whose account it is. */
const ROW_TEXT: Record<(typeof NAMED_PROVIDERS)[number] | "other", {
  destination: string; what: string; who: string; retention: string;
}> = {
  icloud: {
    destination: "Apple (iCloud mail and calendar)",
    what: "Home signs in to Apple with the app-specific password the person saved and reads or changes only what they allowed: mail they ask about, calendar events they ask about, mail they approve sending, and unsubscribe requests they approve. Home keeps no copy of mail or calendar after the answer, and nothing leaves unless a person asks or approves.",
    who: "Apple, for each person who linked an iCloud account",
    retention: "Home keeps the app-specific password encrypted until the person disconnects the account, then deletes it. Apple keeps whatever its own mail and calendar keep.",
  },
  google: {
    destination: "Google (Gmail and Google Calendar)",
    what: "Home signs in to Google with a sign-in the household's own Google client created, and keeps an encrypted refresh token for it. It reads or changes only what the person allowed: mail they ask about, calendar events they ask about, mail they approve sending, and unsubscribe requests they approve. Home keeps no copy of mail or calendar after the answer, and nothing leaves unless a person asks or approves.",
    who: "Google, for each person who linked a Google account",
    retention: "Home keeps the refresh token encrypted until the person disconnects the account, then deletes it. Google keeps whatever its own mail and calendar keep.",
  },
  microsoft: {
    destination: "Microsoft (Outlook mail and calendar)",
    what: "Home signs in to Microsoft through Microsoft Graph, using the household's own app registration. It reads or changes only what the person allowed: mail they ask about, calendar events they ask about, mail they approve sending, and unsubscribe requests they approve. Home keeps no copy of mail or calendar after the answer, and nothing leaves unless a person asks or approves.",
    who: "Microsoft, for each person who linked a Microsoft account",
    retention: "Home keeps the sign-in token encrypted until the person disconnects the account, then deletes it. Microsoft keeps whatever its own mail and calendar keep.",
  },
  fastmail: {
    destination: "Fastmail (mail and calendar)",
    what: "Home signs in to Fastmail with the app-specific password the person saved and reads or changes only what they allowed: mail they ask about, calendar events they ask about, mail they approve sending, and unsubscribe requests they approve. Home keeps no copy of mail or calendar after the answer, and nothing leaves unless a person asks or approves.",
    who: "Fastmail, for each person who linked a Fastmail account",
    retention: "Home keeps the app-specific password encrypted until the person disconnects the account, then deletes it. Fastmail keeps whatever its own mail and calendar keep.",
  },
  other: {
    destination: "the mail and calendar server each person linked",
    what: "Home signs in to that server with the password or token the person saved and reads or changes only what they allowed: mail they ask about, calendar events they ask about, mail they approve sending, and unsubscribe requests they approve. Home keeps no copy of mail or calendar after the answer, and nothing leaves unless a person asks or approves.",
    who: "the server the person entered, which may be your own",
    retention: "Home keeps the password or token encrypted until the person disconnects the account, then deletes it. The server keeps whatever its own mail and calendar keep.",
  },
};

/** One provider's row. `key` is a named provider, or "other" for the
 * combined own-mail-server row. */
function rowFor(key: keyof typeof ROW_TEXT): PrivacyConnection {
  const text = ROW_TEXT[key];
  return {
    id: key === "other" ? "platform:account-other-server" : `platform:account-${key}`,
    source: "MaiPai Home",
    sourceKind: "platform",
    destination: text.destination,
    when: WHEN,
    what: text.what,
    who: text.who,
    optIn: true,
    retention: text.retention,
    direction: "outbound",
  };
}

/** One privacy row per provider with at least one live (not revoked)
 * linked account, across all people. Named providers come first in a
 * fixed order; every other provider value shares one combined row. A
 * provider with no live account gets no row, the same "no connection,
 * no row" rule the rest of the privacy table follows. */
export function accountPrivacyRows(): PrivacyConnection[] {
  const live = db.select({ provider: linkedAccounts.provider, verbs: linkedAccounts.verbs }).from(linkedAccounts)
    .where(sql`${linkedAccounts.revokedAt} is null and ${linkedAccounts.status} != 'revoked'`)
    .all();
  const providers = new Set(live.map((r) => r.provider).filter((provider) => provider !== "youtube"));
  if (providers.size === 0) return [];
  const rows: PrivacyConnection[] = NAMED_PROVIDERS.filter((p) => providers.has(p)).map(rowFor);
  if ([...providers].some((p) => !(NAMED_PROVIDERS as readonly string[]).includes(p))) {
    rows.push(rowFor("other"));
  }
  if (live.some((r) => r.verbs.includes("mail_read") || r.verbs.includes("mail_send"))) {
    rows.push({
      id: "platform:mailing-list-unsubscribe",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "mailing list publishers and the linked mail server",
      when: "when someone asks Home to unsubscribe and approves the request",
      what: "Home sends the approved request to the publisher's listed website or sends an unsubscribe email from the linked mail account, following the person's mail send settings. The request is sent only after the person approves it.",
      who: "the publisher named by the mailing list and, for an email request, the linked mail server",
      optIn: true,
      retention: "Home keeps no copy of the request after the answer. The publisher and mail server keep it under their own rules.",
      direction: "outbound",
    });
  }
  if (live.some((r) => r.provider === "youtube")) {
    rows.push({
      id: "platform:youtube-account",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "the household's Stack",
      when: "when someone links, refreshes or unlinks a YouTube account with a TV device code",
      what: "Home sends the device-code and account-token requests to the Stack. The Stack handles YouTube access; Home does not contact Google or YouTube.",
      who: "the household's Stack and the YouTube account owner",
      optIn: true,
      retention: "Home keeps the account tokens encrypted until the person unlinks the account. The Stack handles its own account data under its settings.",
      direction: "outbound",
    });
  }
  return rows;
}
