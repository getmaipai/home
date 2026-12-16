# Telegram messages in: wiring (2026-12-16)

Page type: design note. Status: architect rejected the first draft on 2026-12-16 with these fixes, now folded in; privacy approved with conditions. Covers `INBOUND-CONNECT-01`,
`INBOUND-TELEGRAM-01` and parity row 22 (`GATEWAY-01`).

Summary: the pairing, decision and polling steps exist and are unwired. This note turns them on for adults only, off by
default, with no tools and no memory in the reply.

## What exists

`lib/inbound/decide.ts` (numeric-id binding, tainted, default-deny), `lib/inbound/pairing.ts` (hashed one-use code,
10 minutes, lockout), `lib/inbound/telegramReceiver.ts` (`pollOnce`, not started by anything).

## Decisions proposed

| Point | Proposal |
|---|---|
| Switch | Household setting `notifications.telegram.inbound`, off by default, owner or admin only; needs the bot token. |
| Who may pair | An adult (band adult; owner, admin or adult role), for their own account only. A child or teen gets no code; a binding whose person stops being an adult stops working, because the band is read on each message, never stored. |
| Band | Adult band and role are read from the person row on every message; `Binding.band` is never trusted. The poll offset is stored, so a restart does not replay messages. |
| Binding store | Table `inbound_bindings` (Telegram numeric user id, person id, created at). Deleted with the person; the person removes it from their notification settings. Not synced. |
| Code | Made by the signed-in person in Settings, shown once, sent by them to the bot as `/pair CODE`. |
| Turn | A written turn in that person's own Telegram conversation with a new `inbound` turn option. Tools stay offered (chat rule 1) and the policy node denies every call, search included. The command router, memory recall, episodes, profile, roster, subject names, project notes, pending asks, the lead-image lookup and the memory judge are all skipped. `background` is not enough for this: read tools, memory recall and router packages still run under it. |
| Safety | Input and output safety checks run as on any turn; crisis lines go back in the reply. |
| Group chats | Ignored without a reply. |
| Rate | At most 20 messages an hour per binding; the sender is told once. |
| What leaves the home | The reply text goes to Telegram, which does not encrypt bot chats. A privacy row shown only while the switch is on names the continuous polling, the replies and the lack of encryption; today's line that nothing asked or said is sent is corrected, and the user privacy page changes in the same commit. The pairing screen says it before a code is made. |
| Logs | No message or reply text, no Telegram id next to a person, never the token URL. |

## Tests first

An unpaired chat is refused; a paired adult gets a reply; a binding of a person who is no longer adult is refused; a turn
from Telegram offers no acting tool and reads no memory; the switch off means no request to Telegram; removing the binding
stops replies; a restore does not revive a removed binding.

## Not in this note

Slack, Discord, WhatsApp; voice notes; pictures; proactive messages beyond today's alerts; any robot path.

## Supersedes

- The unwired defaults in `lib/inbound/decide.ts` callers: `Binding.band` and `Binding.capabilities` are not used by this wiring.
- The sentence in the Telegram privacy row that nothing anyone asked or said is sent. No `RULES.md` change.
