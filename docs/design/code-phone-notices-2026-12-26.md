# Coding sessions: telling a person on a closed phone (2026-12-26)

An adult who turned on closed-app alerts is told on a locked phone when their coding session needs them, finishes or stops with a
problem. The alert names the session and what it needs, and a tap opens that session. Architect item `CODE-NOTIFY-DESIGN-02`. Design only.

This note extends the closed-app push that Home already ships and the coding notification types of `CODE-NOTIFY-01`. It adds no new
channel and sends nothing new out of the home.

## 1. What exists today (read from code, origin/main deec37dba)

| Piece | Where | State |
|---|---|---|
| Closed-app push from the hub, opt-in per adult device, empty request through the browser maker's push service | `backend/src/lib/webPush.ts`, `closedBrowserPush.ts`, table `webPushDevices`, `frontend/src/sw.ts` | Built. Shows "Something is waiting for you." and always opens Activity |
| The switch | Settings, Profile, Notifications: "Alert me when MaiPai is closed" (`ClosedPushSettings.tsx`) | Built, adults only (`isAdultRole`, `pushAllowed`), own profile only |
| Privacy page row | `lib/privacy.ts` `platform:closed-browser-push` | Built: "an empty push request", shown while a device is subscribed |
| Coding types | `lib/notificationTypes.ts`: `coding.needs_you` (rings through quiet hours), `coding.session_done` (held) | Built. Fixed words, no session named. Done carries no session id. Links are the old `/apps/code` addresses |
| A failed or stopped session | none | No notification is raised |
| Installable app, secure origin | `manifest.webmanifest`, the household certificate, Tailscale name for away | Built. No screen tells an iPhone owner to add Home to the Home Screen, which iOS needs for push |
| Telegram, Bark | `lib/telegramChannel.ts`, `lib/barkChannel.ts` | Built. Telegram sends text off the home; Bark has no coding switch |

## 2. Reuse check

| Need | Looked at | Choice |
|---|---|---|
| Reach a locked phone | The shipped closed-app push, Telegram, Bark, a new ntfy channel, the `go` iPhone app | The shipped closed-app push. It is the one path that needs no extra app or account, and the org notification standard already allows a browser maker's push as an opt-in relay. Telegram would send the session name off the home as plain text. Bark and ntfy need another app. `go` is built last |
| Say which session and open it | A push payload (encrypted to the device), or a fetch from the phone to the hub | A fetch. The push stays empty, so what leaves the home does not change and the privacy row stays true |
| Sending, opt-in, age gate, pruning | `sendClosedPush`, `pushAllowed`, `webPushDevices` | Reused as built |

## 3. The design

### 3.1 The push stays empty; the phone asks the hub what is waiting

When the push wakes the service worker, it makes one signed-in `GET /api/notifications/closed-push/waiting` to the hub and shows
what comes back: up to 3 alerts, each with a kind, a title and an address. The route answers only the signed-in person about
their own deliveries of the last 10 minutes that they have not seen, and only for an adult with the switch on.

If the phone cannot reach the hub within 4 seconds or is signed out, the service worker shows today's fixed line and opens
Activity. It never shows an error. The route answers `no-store`, is never logged, rechecks the adult role and Code admission on
every call, and marking alerts seen is a separate POST.

### 3.2 What the alert says

| Event | Title | Line |
|---|---|---|
| A question from the worker | the session's title | "Needs your answer" |
| A held permission | the session's title | "Asks before it goes on" |
| A review request | the session's title | "Wants you to look at the changes" |
| Finished | the session's title | "Finished its work" |
| Stopped with a problem | the session's title | "Stopped with a problem" |

The line is one of these fixed sentences. The question text, the command, file names, code, the person's prompt, the repository
and the branch are never sent to the phone. The title is the session's own name as the sidebar shows it, read at fetch time for its
owner only; it is not written to the delivery row, a log or any admin view, which keep the fixed words of today (rule 6a). A
"Show session names" is off until the person turns it on; with it off the title is "A coding session".

### 3.3 A tap opens the ask

The address is the chat address of that session's conversation (`/chat?conversation=<id>`), so the person lands on the card that
waits. `coding.session_done` and the new type carry the session id the way `coding.needs_you` does. The type links and the action
built in `lib/notifications.ts` move from the old `/apps/code` addresses to chat addresses; the old addresses keep working through the
redirect. A tap on a phone that is signed out lands on sign-in, then the session.

### 3.4 A stopped session is told too

New declared type `coding.session_failed` (person, time sensitive, configurable, template "A coding session stopped with a
problem."). It is raised when a turn ends in failure, when a limit stops it, and when Home marks a session blocked. It is not raised
when the person pressed Stop. Quiet hours class: holds, like done. One alert per session per state change (the existing repeat
key).

### 3.5 Who gets it, and the switches

- Adults only, as the closed-app push is today. A teen or child gets no closed-app alert; that would need its own note.
- The existing switch stays the master. Under it, for a person Code admits: "Coding sessions" (on by default once the master is
  on) and "Show session names" (off by default). Per person, own profile only. A person with coding off never sees the two rows.
- Closed-app alerts are sent only for types that ask for it. Coding types do; every type that pushes today keeps doing so.
- iPhone: the Settings row says, when the browser cannot take push, "Add MaiPai to your Home Screen first, then turn this on."

### 3.6 Privacy

Nothing new leaves the home: the browser maker still gets an empty request. The privacy page row keeps its words. The fetch goes
from the phone to the hub over the household's own address or Tailscale name.

## 4. Rule check

| Rule | How this note keeps it |
|---|---|
| Age gates | Adult only on send and on the new route, each with a test for a teen who holds a Code grant |
| 6a | Delivery rows, logs and admin views keep fixed words; the title is read for the owner at fetch time |
| S6 | One existing surface (the declared types and `trigger`); no banner, dot or loop |
| Org privacy and notification standards | Opt-in relay, off by default, row on the privacy page, declared types |
| Org credentials standard | The route uses the session cookie; no token in the service worker cache |

## 5. Slices (proposed rows for `docs/BACKLOG.md`)

| Row | Scope | Waits on |
|---|---|---|
| `CODE-NOTIFY-02` | The waiting route, the service worker showing kind, title and address, session id on done, chat addresses, the two switches, the iPhone line. Risky surface (a signed-in route and an age gate) | Nothing |
| `CODE-NOTIFY-03` | Type `coding.session_failed`, raised from the turn code | The chat revamp's worker registry and routing landings, which edit the same file |
| `CODE-NOTIFY-04` | User page: get alerts on your phone (add to Home Screen, trust the household certificate) | `CODE-NOTIFY-02` |

Proof on a real locked phone needs a person's phone once; a closed desktop browser is the stand-in until then.

## Supersedes

- `CODE-NOTIFY-01`: the coding type links move from `/apps/code` to chat addresses, and `coding.session_done` gains the session id.
- The closed-app push of 2026-12-21: its text is no longer always "Something is waiting for you."; that line becomes the fallback.
  No type that pushes today loses its push.
- [browser notifications plan](../plans/browser-notifications-2026-09-30.md): its "generic text only" for a closed browser is replaced by
  section 3.2 for coding types. The empty push it decided on stays.

## Decisions for Jesse

None blocking. Backlog row `ENGINE-AVAIL-06b` still says closed-app push is "not started"; it shipped on 2026-12-21 and the row should be closed.

## Architect verdict

APPROVED 2026-12-26, with conditions, all taken into the text or the slices:

1. "Show session names" is off by default, and the coding types carry the privacy flag.
2. The waiting route answers `no-store`, is never logged, and mark-seen is a POST.
3. The route rechecks adult role and Code admission at fetch time; the service worker always shows the fallback within a time
   bound; the per-type closed-app flag defaults to true for every existing type, with a regression test.
4. `coding.session_failed` is declared in `notificationTypes.ts` as time sensitive and adds no new surface.
5. Backlog row `ENGINE-AVAIL-06b` is closed.
