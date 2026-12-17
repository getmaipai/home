# Whole machine: the agent must not approve its own cards (2026-12-16)

A `machine` card is answered only on an approver phone, with a fresh passkey check bound to that one command. Whole machine runs the
agent as its own account on that computer (owner choice below). This closes self-approval; it does not make an approved bad command safe.

PC-SELFAPPROVE-01. Blocks PC-GRANTS-01 slice 5 (whole machine) and the `machine` path of PC-CHATCODE-01. Builds on
[computer grants](computer-grants-2026-12-16.md) and [Chat cards](chat-code-2026-12-16.md).

## The gap
In whole machine the agent runs with the person's account and no sandbox (PC-GRANTS-01). One approved command can then reach:
- **The person's browser sign-in.** The hub session is one `session` cookie (`lib/session.ts`: HttpOnly, SameSite=Strict, days long).
  The same account can read the browser's cookie store, relaunch the browser with a debugging port, or drive it with clicks.
  `requireAuth` accepts that cookie, so `POST /api/code/sessions/{id}/requests/{request}` would take the agent's own "allow".
- **Everything else the cookie opens.** Cards of the person's other sessions (hub sandbox, other computers), Apply, push, pull
  request, Auto edit, and (if the person is an admin) grants and approval settings.
- **Typed secrets.** A PIN or password typed on that computer can be keylogged once and reused. The Adult lock proof
  (`lib/adultLock.ts`) is a PIN or passkey check from the same browser, so it adds nothing here.
- **Hub data**, on the hub's own computer with `hub_data`: a writable `hub.db` lets it add devices, grants or audit rows directly.

What does not open a card today, and stays that way: the helper's key (the channel has no frame that settles a held request), API keys
(`requireAuth` reads only the cookie), and the Chat model (PC-CHATCODE-01 has no allow action).

## The three options weighed
| Option | Stops | Leaves open |
|---|---|---|
| (a) Agent runs as its own OS account | Browser cookies, Keychain, SSH keys and files of the person; keylogging the person's session; signalling the helper or browser; Stop really ends everything (the account's processes are killed) | World-readable files, the network, local privilege-escalation bugs. Needs the admin password at install (the `.pkg` already asks; `.deb` runs as root). "Whole machine" becomes "the whole machine as its own user": the person's files only through shared folders, no person-only tools |
| (b) Approve only on a device that is not that computer | The cookie, helper key and API keys on that computer approve nothing | A device enrolled by mistake on that same computer. The hub cannot see where a browser runs; it can only check which device and key signed |
| (c) Fresh sign-in per card, never stored | Replay of a stolen cookie or an old proof | Done on that computer: a PIN is keylogged, a passkey prompt can be shown beside a fake card the agent draws. Weak alone |

(b) with (c) closes self-approval on the hub. Only (a) protects the person's other sign-ins and files from a bad approved command.

## Recommendation
1. **Approver phone (b), enforceable.** An admin marks one of the person's paired `phone` devices (Quick Connect, `routes/deviceAuth.ts`)
   as the person's approver. Marking or unmarking needs that admin's passkey check and is refused while the person holds a live
   `machine` grant; removing an approver revokes all their `machine` grants and ends those sessions within 5 seconds. So the agent can
   never enrol one: by the time it exists, the list is frozen. A `machine` grant cannot be made for a person with no approver.
   The approver counts only on a session redeemed from that device's token (`POST /api/auth/devices/redeem`, which sets `deviceId`);
   the cookie Quick Connect hands out at pairing carries no device and never counts.
2. **Per-card passkey (c), bound to the command.** On the approver phone the card asks for the person's passkey with user verification
   `required` (the sign-in ceremony keeps `preferred`). The challenge holds the card id and a sha256 of computer, folder and whole command; the ticket is single use, 60 seconds,
   in memory only (the Adult lock's ticket pattern). PIN and password never answer a `machine` card. Scope is always `once`.
3. **Wide, not just the card.** While a person holds any live `machine` grant, every Code action of theirs that widens what runs (answer
   allow, Apply, push, pull request, mode change, and for admins grant and approver changes) needs the same phone check. Deny,
   Stop and taking an allowance back only reduce and stay one tap.
4. **Separate account (a), recommended.** The installer creates a standard account (not an admin) for the agent; the helper runs as
   the person and starts the agent as that account. Folders the person offers are shared through an access list. Stop kills every
   process of that account.
5. **Hub's own computer.** The helper refuses `machine` when its agent account can write the hub's install or data folder (an
   access check, not a guess). `hub_data` for `machine` means read only.
6. **Cards, Code screen and Chat.** The shipped kit ApprovalCard as it ships (rule 9): off the approver phone, `onAllowOnce` and
   `onAlwaysAllow` are left out (the card then shows Deny only) and `subtitle` says "Approve this on your phone"; on the phone,
   `onAllowOnce` runs the passkey check, then posts. No new Element, prop or wrapper. Chat's `code-request` binding does the same, and
   the route refuses a cookie-only allow either way.

## Reuse check
Reused: `lib/passkeys.ts` (`@simplewebauthn/server`; only the challenge and `userVerification: "required"` differ), the Adult lock's
single-use in-memory ticket (`issueTicket`, `TICKET_MS` pattern; a 15 minute unlock proof does not fit a per-command answer), device
records and device-token redeem (`lib/devices.ts`, `routes/deviceAuth.ts`), Quick Connect pairing, grant revoke and the 5 second
recheck (PC-GRANTS-01), `settingsAudit` rows, ApprovalCard. New: an approver flag on a device, the command hash in the challenge, and
the installer's agent account. For (a), prebuilt: macOS `sysadminctl -addUser` and Linux `useradd --system` from the installers already
planned; Anthropic's sandbox-runtime and bubblewrap bound processes, not accounts, so they do not replace it. Not used: TOTP (a code
typed on that computer can be read off it), an IP or user-agent check (a guess).

Audit: `answered_yes` notes "on the approver phone"; admins see that phrase, never a device id (rule 6a).

## What still remains
- An approved bad command, under either option, does whatever its account can do on that computer. The card is judgment.
- Under "as you": the person's browser sign-ins, including the hub (chats, memory), and their keys. Under the separate account:
  world-readable files and the home network.
- A synced passkey also on that computer: harmless without the approver phone's session.
- An admin who enrols that computer's own browser as the "phone": then (b) collapses to (c). The screen says to use a phone. A device
  attested key (the iPhone app, Go) would make this provable; not built yet.

## Failing-first tests
1. A `machine` card answered with the person's cookie and no approver session: 403, and the agent stays held.
2. Approver session with no ticket, a ticket for another card or command, a used ticket, or one past 60 seconds: 403.
3. A PIN or password check cannot mint a `machine` ticket; `scope: "session"` on a `machine` card: 400.
4. With a live `machine` grant, an allow on the person's hub sandbox session and on a folders session needs the phone; deny does not.
5. Apply, push, pull request and mode change by that person need the phone; an admin's grant change needs the admin's phone.
6. Marking an approver while a `machine` grant is live: refused. Removing one: sessions end within 5 seconds.
7. The helper's key and an API key against the answer route: 401. A static test: no channel frame handler calls `settleRequest`.
8. Chat: a `code-request` for `machine` renders the phone message; its post with the cookie alone: 403.
9. Helper on the hub's computer with a writable data folder: refuses `machine` and says why.
10. Separate account: the agent's uid differs, it cannot read the person's cookie store or `~/.ssh`, it is not an admin, and after
    Stop no process of that account is left.

## Rules read
0, 6a (audit phrase only; the 2026-12-16 exception already covers the command audit), 9 (ApprovalCard as it ships), C3, C7, C10,
D1 (untouched). No rule change.

Architect verdict (2026-12-16): APPROVED (rules 0, 6a, 9, C3, C7, S6), after a first REJECTED for a missing reuse check and Element.

## Owner choices
- Whole machine runs as **a separate helper account** (recommended) or **as you** (the plan as approved). Either way the fix above stops
  self-approval.
- With "as you", the hub keeps no `hub_data` write for `machine` on its own computer (recommended) or allows it with the warning that the
  agent can then change the hub itself.

## Supersedes
In [computer grants](computer-grants-2026-12-16.md): the Whole machine row ("runs as the installing account", if the owner picks the
separate account), G4's "answers come only from the grantee's hub session" (now: from the approver phone, with a passkey per card),
G6 under the separate account, and `hub_data` for `machine`. In [Chat cards](chat-code-2026-12-16.md): the `code-request` Allow for a
`machine` session. The rest of both stands.
