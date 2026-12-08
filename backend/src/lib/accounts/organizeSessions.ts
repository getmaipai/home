// MAIL-ANALYZE-06 part D: the one place a linked account becomes a live mail organize session (the write-side
// counterpart of openMailSessionFor for the sweep/plan/undo path). The row's provider and auth pick the adapter and
// the preset exactly the way sessions.ts does for reads: password accounts (icloud, fastmail, other) open IMAP
// organize with the app password from secretFor; Google opens IMAP organize over the broad mail.google.com grant with
// an OAuth bearer token from googleTokenSource, while a narrow grant (gmail.readonly) cannot write and is refused;
// Microsoft opens the Graph organize adapter with microsoftTokenSource. Moving mail is a write, so callers pass
// "mail_send", the strictest mail verb that exists. Errors crossing out are MailError kinds only: never a secret,
// never a token, never provider text.
import { googleTokenSource } from "./google";
import { microsoftTokenSource } from "./graphMail";
import { toMailErrorFromToken } from "./imap";
import { openImapOrganizeSession, type ImapOrganizeSession } from "./imapOrganize";
import { openGraphOrganizeSession, type GraphOrganizeSession } from "./graphOrganize";
import { MailError } from "./mailSession";
import { defaultStore, resolvePreset, type PresetKind, type PresetStore } from "./presets";
import { secretFor, type LinkedAccountVerb, type LinkedAccountWire } from "./store";
import type { OAuthDeps } from "./oauth";

/** What a caller may replace: the OAuth wiring, the preset store, and each organize adapter's open function. */
export interface OrganizeSessionDeps {
  oauth?: OAuthDeps;
  presets?: PresetStore;
  openImapOrganize?: typeof openImapOrganizeSession;
  openGraphOrganize?: typeof openGraphOrganizeSession;
}

/** Options an organize session open takes. */
export interface OpenOrganizeOptions {
  deps?: OrganizeSessionDeps;
}

/** True when this row's provider and auth pair can be opened at all (sessions.ts's pairing): oauth rows are
 * google/microsoft, everything else that works here is a password row. */
function pairingOk(account: LinkedAccountWire): boolean {
  if (account.provider === "google" || account.provider === "microsoft") return account.auth === "oauth";
  return account.auth === "password";
}

/** The preset store to read from when a caller gives none. */
function presetStore(deps: OrganizeSessionDeps): PresetStore {
  return deps.presets ?? defaultStore;
}

/** One live organize session for one linked account, chosen by its provider. Throws MailError with a kind only. */
export async function openOrganizeSessionFor(
  actor: { id: string },
  account: LinkedAccountWire,
  verb: LinkedAccountVerb,
  opts?: OpenOrganizeOptions,
): Promise<ImapOrganizeSession | GraphOrganizeSession> {
  const deps: OrganizeSessionDeps = opts?.deps ?? {};
  try {
    // Organizing writes: the row must grant this verb (callers pass mail_send) or it is not connected.
    if (!account.verbs.includes(verb)) throw new MailError("not_connected");
    if (!pairingOk(account)) throw new MailError("not_connected");
    if (account.provider === "microsoft") {
      const tokenSource = microsoftTokenSource(actor, account.id, verb, deps.oauth);
      return await (deps.openGraphOrganize ?? openGraphOrganizeSession)({ tokenSource });
    }
    if (account.provider === "google") {
      // Only the broad mail.google.com grant works over IMAP for writes; gmail.readonly cannot move or flag,
      // so a narrow-grant row is not connected for organizing.
      if (!account.granted_scopes.includes("https://mail.google.com/")) throw new MailError("not_connected");
      const preset = resolvePreset("google", presetStore(deps));
      if (preset === null) throw new MailError("not_connected");
      const tokenSource = googleTokenSource(actor, account.id, verb, deps.oauth);
      // An OAuth row holds no stored password; the token source signs the connect instead.
      return await (deps.openImapOrganize ?? openImapOrganizeSession)(
        { user: account.account, secret: "" },
        preset.imap,
        { tokenSource },
      );
    }
    // Password auth: the preset named by the provider, or the iCloud preset for a provider Home does not know.
    const kind: PresetKind = account.provider === "fastmail" || account.provider === "other" ? account.provider : "icloud";
    const preset = resolvePreset(kind, presetStore(deps));
    if (preset === null) throw new MailError("not_connected");
    const secret = secretFor(actor, account.id, verb);
    if (secret === null) throw new MailError("not_connected");
    return await (deps.openImapOrganize ?? openImapOrganizeSession)({ user: account.account, secret }, preset.imap);
  } catch (err) {
    // A token failure maps through the mail kinds; anything else that is not already a MailError becomes failed.
    if (err instanceof MailError) throw err;
    throw toMailErrorFromToken(err);
  }
}
