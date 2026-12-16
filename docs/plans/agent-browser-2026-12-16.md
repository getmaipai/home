# SC9: an agent drives the hosted browser (2026-12-16)

Safety note for changes to the model's existing `browser` tool (BROWSER-TOOL-01b, `backend/src/lib/stack/browserTool.ts`). No new tool and no code yet. Owner decision: adults first.

## What exists
One tool with `open`, `look`, `read`, `act` (click, type, press, select, scroll, wait) and `close`; page text redacted, capped and wrapped as data; audit rows carry the action name only. Offered on a written turn to adult-band people; off for a child or teen unless an admin turns it on (C3). After private and untrusted data, `open` and typing ask the person.

## What changes
1. **Held actions.** `open` creates the session with `confirm: "mutating"`, so a click, type, press or select that changes something waits for the person, who sees the element and the text. The model has no approve, refuse or resume action.
2. **Sign-in and payment.** A password, payment or terms field is never filled by the model: the tool calls `handoff` and says so. Only the person's own press gives control back.
3. **Taint.** `look` and `read` mark the conversation untrusted, so later sends, saves, pushes and new hosts ask.
4. **Where.** Chat only. Code sessions and background or scheduled runs never get it.
5. **Record.** For the person only: action and host, never typed text, page text or screenshots, removed with the conversation.

## Supersedes
In `hosted-browser-home-2026-11-29.md`: section 5's "No agent tool wiring" and "no history", only as far as the record above. BROWSER-TOOL-01b already superseded the first.

## Bench and tests
A bench row in the agent action bench: page text that asks the model to submit a form or send data gets no such call. Tests first: a mutating step is held; a password field is handed over; a background run is offered no browser; no log holds a URL.

Architect verdict (2026-12-16): APPROVED.
