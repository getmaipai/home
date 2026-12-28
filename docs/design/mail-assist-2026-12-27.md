# Mail assist design note — 2026-12-27

## Current foundation

Home offers a bounded mail tool for search, read, identify, draft and send. Mail is per-person, role-gated and tainted as private, untrusted input. IMAP mail has a private 90-day local search copy; list-unsubscribe details and VIP senders already work. Draft/send writes use exact approval cards and a once-only send claim. Contacts already have a separate approved-plan writer, including a limited “add from email” path. `mailRules.ts` and `mailRulesStore.ts` already provide rule planning, local storage and firing records; work on standing rules must inspect and extend those paths, never add a parallel store. See `docs/user/connected-accounts-mail.md`, `backend/src/lib/accounts/mailTool.ts`, `mailSend.ts`, `mailIndex.ts`, `mailListsTool.ts`, `mailSession.ts`, `imap.ts`, `mailRules.ts`, `mailRulesStore.ts`, and `contactsTool.ts`.

## Proposed work

### A — expiry judgment and archive

The model alone judges from the selected message and conversation whether a time-sensitive message appears expired. Do not use keyword lists, regexes, classifiers or other deterministic expiry lists. This does not require changing design rule 1: expiry is a mail-tool judgment about message content, not a code rule deciding that open-ended wording needs a search or tool. Archive is a separate write and requires its own exact-message approval through the existing mail write gate, preserving private-mail taint rules. Never archive or delete automatically; deletion is not part of this proposal.

### B — standing rules for new mail

For new mail only, reuse and extend the existing `mailRules` / `mailRulesStore` rule plan, store and evaluator. Any rule activation requires explicit approval; only the rule's owner can approve, view, edit, disable or undo it. Show sample matches before approval. Apply idempotently, keep an audit trail, and provide undo for effects that can be undone. Preserve account/person scope and existing taint and write-gate behavior. Do not create a parallel rule store or imply that Home-local rules are provider rules where the provider has no supported API. Activation is an owner action, not implied by a model suggestion.

### C — revisable Home-owned draft

Home may replace only a draft that Home itself created and still owns, bound together to the person, linked account and stable provider draft id. A revision invalidates any earlier send approval; sending still requires the existing exact card/hash approval for the final recipients, subject and body, and the once-only claim. Never delete or replace another draft. If saving a replacement or removing the prior Home-owned draft fails, preserve a visible, recoverable state that identifies what succeeded and what remains; no failure may silently lose a draft or leave the person without a recovery path. Keep read-only and no-send-permission behavior distinct without exposing another person's account.

### D — discussed-message cards

Build a card from the grounded message selected in the current conversation, with safe sender, subject, date, preview, and Home view. Every action is bound to that selected message identity and routes through its existing write approval path. Use only shipped Kit Elements and their own props/variants; if the needed appearance is unavailable, add a commons prop or variant first. Do not put layout or visual overrides on kit Elements or wrap them. A provider deep link may be shown only when that provider documents the link form; otherwise use the Home view. Keep message content tainted and out of logs.

### E — sender to contacts

This is already covered by CONTACTS-01's existing approved-plan contact writer and its limited `add_from_email` path. Treat E as a duplicate; expose/use that approved-plan writer from the discussed-message flow rather than creating another contact-writing path.

## Supersedes

This note supersedes only the five ranked proposals A–E in the earlier, unreviewed text of this same file: it narrows A to model judgment plus separately approved archive, narrows B to the existing rule system and new mail, replaces C's draft lifecycle, constrains D's card implementation and links, and records E as covered by CONTACTS-01. It does not supersede or amend `docs/design/RULES.md`, any accepted mail design record, or the CONTACTS-01 backlog item.
