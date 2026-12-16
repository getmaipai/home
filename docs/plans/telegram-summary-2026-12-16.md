# PA5, Telegram path for the account brief (draft for the architect)

Decision already made by the owner (decision 2 of the gap note): per-person opt-in, with a plain line beside the switch. Everything else here is proposed.

## What changes
A brief built from a person's own mail and calendar may also be sent to that person's own linked Telegram chat. Today it never is (BRIEF-READONLY-01).

## Rules
1. Setting `notifications.brief.note.telegram` (the existing per-type channel choice), default off. Only the person turns it on. No household default, no admin override.
2. Adults only (owner, admin, adult). A teen, child or guest never gets the switch, and the send path checks the role again.
3. It needs a linked chat id. Without one nothing is sent and nothing fails.
4. The message is the same short note shown in the app, after `deliverBrief`'s schema check. Never a raw model reply, never a mail body, attachment, address or link. If the note names a sender or subject, that leaves the house: the line beside the switch says so.
5. `brief.failed` and `mail.reply_arrived` stay in-app only.
6. A failed Telegram send never fails the brief. The in-app note always goes first.
7. The brief turn keeps its read-only allowlist and both taint bits. The model cannot send Telegram: only `runReadonlyBrief` does, after the turn ends.

## The line beside the switch
"Your note is sent through Telegram's servers. It can include names and subjects from your mail and calendar."

## PRIVACY.md entry (org .github repo)
"- **A person may send their own account note to Telegram (owner's ruling).** It is off by default, adults only, and each adult turns it on for their own linked chat. The short note, which can name senders, subjects and events, then passes through Telegram's servers. No mail body, attachment or address is sent, and nothing else about the account changes. The settings switch says this in plain words and the privacy page gains its row."

## privacyRows.ts
One row, shown only while at least one person has the switch on: destination Telegram, data "the short account note (may name senders, subjects, events)", off switch = that setting.

## Code
- `backend/src/lib/accounts/briefReadonly.ts`: header and doc comment name the exception; after a successful `deliverBrief` with `sent`, call `deps.sendTelegram` only when `deps.telegramOptIn?.(person.id)` is true.
- `briefReadonly.test.ts`: the "never Telegram" tests become "never without opt-in" and keep the mail-triggered case.
- `notificationKeys.ts`, `notificationTypes.ts`: the per-person key for `brief.note`, adult only.
- `privacyRows.ts` plus its test.

## Tests (each fails today)
Default off sends nothing; opted-in adult sends exactly once; teen and child with the key forced on send nothing; no chat id sends nothing; send throws and the brief still reports ran; `brief.failed` never sends; privacy row appears only while on.

## Open for the architect
Whether sender names and subjects may go at all, or only a count with "open the app". The owner's decision did not say.

## Architect verdict (2026-12-16): APPROVED with conditions
Names and subjects may go. The existing notification path is used (`notifications.brief.ready.telegram`), with no second sender; `brief.failed` is not configurable; the adult role is checked again when channels are resolved; links, addresses and numbers are removed in code; the `platform:telegram` privacy row says so.

## Supersedes
The "never Telegram" part of BRIEF-READONLY-01, for an adult who turns the switch on. Owner decision: gap note, decision 2 (2026-12-15).
