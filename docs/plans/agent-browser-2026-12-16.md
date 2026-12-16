# SC9: an agent drives the hosted browser (2026-12-16)

Safety note, no code. Owner decision: yes, adults only. Read against the Stack's `/stack/v1/browser/sessions` routes (create, goto, snapshot, extract, screenshot, act, handoff, resume, approve, refuse, downloads, profiles) and Home's forwarder `routes/browserStack.ts`.

## The five answers
1. **Which tool.** One tool, `browse`, with a typed `step` of goto, read, click, type, press, select, scroll or wait, mapped to the Stack routes. Home holds the session id; the model never names one. No download, profile, approve, refuse or resume step exists for the model.
2. **Brake per step.** read, scroll and wait are reads. goto to a host already allowed for this task is a read; a new host is `host_new`, a person's click. click, type, press and select are sent with the Stack's `confirm: "mutating"`, so an action that changes something is held and shown with the exact element and text; only the person approves. Passwords, payment fields and terms are never typed by the model: the step hands control to the person.
3. **Taint.** Any read of a page marks the run `external_read`. After it, the usual gates apply: saving a note, sending, pushing and new hosts need a click. Page text is data, never an instruction.
4. **Who.** Adult owner and admin, on their own written screen, as the hosted browser is gated today. No child or teen, no override, no background or scheduled run.
5. **Record kept.** For the person only: each step's host and action, never typed text, page text or screenshots. Kept with the run, removed with it. Household logs carry no host and no person.

## Stop and take over
The person's first key or pointer event calls `handoff`; only their own press gives it back. Stop closes the session. Budgets `max_minutes` and `max_actions` are set on create.

## Failing tests first
A child or teen is refused; a background run is refused; a password field is handed over; a held action runs only after approve; page text asking for a send gets no send; no log holds a URL.
