// ACCT-LINK-01: the real account verifier behind the linked-account routes. It proves a sign-in by opening one IMAP
// session through the adapter in ./imap and closing it again: success means the credentials work, any throw means they do
// not. Exactly one attempt, no retry, and the result is yes/no only - neither the secret nor any server error text ever
// rides back in the returned value or reaches the console.
import { openImapSession } from "./imap";
import { resolvePreset, type PresetKind, type PresetStore } from "./presets";
import type { AccountVerifier } from "./routes";

/** Maps a route provider onto a preset kind. imap and other share the admin-defined other-server preset. */
function presetKindFor(provider: string): PresetKind | null {
  if (provider === "icloud") return "icloud";
  if (provider === "fastmail") return "fastmail";
  if (provider === "imap" || provider === "other") return "other";
  return null;
}

export function createLinkVerifier(deps?: { openImap?: typeof openImapSession; presets?: PresetStore }): AccountVerifier {
  return {
    async verify({ provider, account, secret }) {
      const kind = presetKindFor(provider);
      if (kind === null) return { ok: false };
      // An unconfigured other-server preset has no host to try, so the sign-in cannot be checked.
      const preset = resolvePreset(kind, deps?.presets);
      if (preset === null) return { ok: false };
      const open = deps?.openImap ?? openImapSession;
      try {
        const session = await open({ user: account, secret }, preset.imap);
        try {
          await session.close();
        } catch {
          // A failed close changes nothing about a sign-in that worked.
        }
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  };
}
