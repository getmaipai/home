# The Stack's hosted browser in Home (design note, 2026-11-29)

Item: BROWSER-08 (Stack backlog), HOME-BROWSER-01 here. Status: architect APPROVED with edits 2026-11-29 (edits applied). Builds on
[stack-menu-in-home-2026-11-27.md](stack-menu-in-home-2026-11-27.md) (the Stack section and its menu) and the Stack's
`docs/plans/hosted-browser-2026-11-28.md` (the capability, built and on the Stack's main).

## Supersedes

Nothing. Home has no browser feature today.

## What Jesse asked for

The hosted browser is a Stack capability, not an app. The Stack owns the management page; Home reuses it, the way it reuses Models.
Jesse looked for it in Home on 2026-11-29 and it was not there.

## What exists today

- The Stack has the capability: sessions under `/stack/v1/browser/sessions`, a viewer websocket, a switch (`stack.browser.enabled`, off by default).
- `commons` has the page: `StackBrowserPage` in `ui` (0.5.790 and later) over an optional `browser` client on `StackClient`, and the menu entry
  `browser` ("Hosted browser") in `spec/stack/screens.json` (0.1.503 and later).
- Home's Stack section draws screens from `screens.json`. Home pins `ui` 0.5.791 and `spec` 0.1.501, so it does not know the entry yet.
- Home forwards each Stack page through its own routes (`/api/ai/stack`, `/api/loras/stack`), each behind Home's gate: signed in, adult owner or admin.
- Home has websocket code for speech (`routes/stt.ts`, `hono/bun`). Nothing relays a Stack websocket.
- A person's browser cannot reach the Stack. Home's page policy is `connect-src 'self'`, so the picture must come through Home.

## Design

### 1. The menu

Bump the `spec` pin to 0.1.503 or newer. The Stack tab then lists "Hosted browser" under Models. Home maps the kit name `StackBrowserPage`
to the shared component, the same way it maps `StackLorasPage`. No Home screen, no Home copy of the page.

### 2. One forwarder

`/api/browser/stack/*` mirrors the Stack's session routes one for one: list, create, handoff, resume, approve, refuse, close. Each call runs
Home's gate (signed in, adult owner or admin), passes the call to the Stack unchanged, returns the Stack's status and sentence as they are, and
writes one audit line for a change (person id and the route, never an address or any page content). Create always sends `driver: "person"`: a
person at a Home screen is never the agent. Home stores nothing.

### 3. One relay for the picture

`GET /api/browser/stack/{id}/stream` upgrades to a websocket after the same gate and a same-origin check on the request. Home opens the Stack's
`/stream` for that session with Home's own credentials and passes frames both ways:

- Down: binary JPEG frames and small JSON state messages, unchanged, at most 1 MB per frame (a larger one is dropped). Only the newest frame
  matters, so Home drops a frame when the browser's socket is backed up (more than one frame unsent) instead of queueing it.
- Up: only the Stack's closed set of input messages (pointer, key, address), at most 2 KB each, at most 120 messages a second per socket; extra
  messages are dropped, not queued. Anything else is dropped. The clipboard bridge (2026-11-30) adds `paste` (the person's clipboard text, up to 16,000
  characters, the one message allowed to exceed 2 KB), `copy` and `cut`; the Stack answers a copy with `{t:"clip",id,text}`, the one text message
  from the Stack allowed to exceed the 4 KB state limit (same 16,000 character cap). Neither is kept or logged here.
- At most one viewer socket per person at a time (a second replaces the first). A socket with no traffic either way for 5 minutes closes.
- Either side closing closes the other. Home keeps no copy of a frame, a key or an address, and never logs them.

Credentials: the browser's socket authenticates with the person's session cookie through `requireAuth`, as the speech socket does. A request whose
`Origin` is not Home's own host is refused with 403 before the upgrade. The session id is the only thing in the address; it is not a secret. Home's
credentials for the Stack stay in the backend: they are never sent to the browser, never in an address, and never logged.

### 4. Who may use it

The gate is the Stack-section gate: an adult owner or admin, on a person's own written screen. A teen, a child, a guest, a spoken turn, a glance screen
and a TV get no route and no menu entry. The forwarder reuses the existing `NOT_ADULT` check of the other Stack forwarders (`gate` in `aiStack.ts`)
and the own-written surface test the Styles forwarder uses; it adds no gate of its own. The list route returns every session the Stack has: the
Stack knows no people, and everyone who passes this gate is an adult administrator of the same household Stack, the same view the Stack admin page gives.
Adult owners and admins only for now. The browser can sign in to a person's own accounts, which is why it is not a family screen. A family
member opening it, and a per-person record of sites visited, are later work and need their own note.

### 5. What Home does not do

No agent tool wiring (an agent calls the Stack's API through a separate plan). No profiles, no downloads, no history. The Stack keeps the
switch: when it is off the page shows the Stack's own sentence ("The hosted browser is switched off. Turn it on in Settings, Browser.").

## Failure modes

| What happens | What the person sees |
|---|---|
| The Stack is not answering | The Stack-unreachable sentence every forwarder uses; the relay closes with a reason. |
| The browser switch is off | The Stack's own sentence from create. |
| The viewer socket drops | The page shows no picture and offers to reconnect; the session stays open on the Stack until it idles out. |
| A person who is not an adult owner or admin opens the address | 403 with the sentence the other Stack forwarders use. |

## Tests

- Forwarder: gate per role, status and sentence passed through, `driver` forced to `person`, one audit line, none for a read.
- Relay: a fake upstream; auth and same-origin refusals; unknown input dropped; oversized and over-rate input dropped; a backed-up client loses
  frames and not the connection; closing either side closes both; nothing logged.
- Client: Home's `StackClient` `browser` client calls the forwarder paths (list, create with `driver` forced, handoff, resume, answer, close) and opens the relay address; a refusal becomes a `StackClientError` with the Stack's sentence.
- Page: the shared page's own tests live in `commons`; Home adds a mount test and one preview at desktop and phone width, opened and judged.

## Slices

| Slice | Size | What | Acceptance |
|---|---|---|---|
| HOME-BROWSER-01 | S | Repin `spec` and `ui`; the forwarder; Home's `StackClient` `browser` client; the kit-name mapping. | Home's Stack tab lists Hosted browser; start, take over, give back and close work against a Stack with the switch on. |
| HOME-BROWSER-02 | M | The relay and its tests. | The live picture shows in Home and a person's input reaches the page; the relay tests above pass. |
| HOME-BROWSER-03 | S | Preview, docs (`docs/user`), backlog rows. | Screenshots opened and judged at both widths. |

## Open questions

None blocking. Whether to open it to family members later is Jesse's call; the default here is no.
