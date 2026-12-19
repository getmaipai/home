# Parity scorecard: Dots, Duet, Muse and the friend's app

Page type: status scorecard (a working record, never published). Audience: the owner and developers. Read against `origin/main` at `d854c5fc6`; the live hub runs `sha-c89499e`.

Home chats, remembers and acts with approval on the live hub. It does not yet speak first: reply alerts are live but never tried on a real account, and the morning note has not been seen working there. Coding works on a dev hub with a real agent; on the live hub a turn waits about two minutes and the agent cannot ask a question (fixed on main).

## Counts

| Source | Working on live hub | On main, not live | Partly | Not started | Not planned |
|---|---|---|---|---|---|
| ChatGPT Dots | 10 of 30 | 9 | 5 | 2 | 4 |
| Claude Duet | 9 of 27 | 9 | 5 | 0 | 4 |
| Meta Muse | 11 of 31 | 10 | 5 | 2 | 3 |
| Friend's app | 22 of 35 | 11 | 2 | 0 | 0 |
| Skydive note (extra) | 11 of 19 | 5 | 1 | 0 | 2 |

## Read this first

- **Live hub `sha-c89499e` (checked 2026-12-17):** not on it yet are the morning-note fix and muting one conversation.

- **Coding proof 2026-12-17:** dev hub, real sandbox, a small local model (Qwen3 8B) behind a stand-in Stack, not the household's model or the live hub.
- **Every Coding sessions row rests on its first row.** "Works on live hub" there means the control is in the shipped code, not that a live run was seen.
- **From Chat (CHAT-ASSIST-01, 2026-12-17):** an adult can ask Chat to start, answer or stop an errand, add or stop a scheduled task, watch a price, move playback to another of their screens, say what is running, and change the tool permission rules. Stops, price confirmation and rule changes show an approval card. A full turn keeps this tool; a rarely used one gives way (RULES rule 1, on the live hub). Device schedules and timers were already possible.
- **Seen on screen:** filled for the screens opened on a dev hub on 2026-12-16; "no" means not yet opened. The "Code is not ready" line now wraps in full under the box at every width (CODE-UI-04).
- **Biggest gaps:** nothing has been seen speaking first on the live hub; no coding run has been tried from the live hub, and it needs the fixes above; no real mail account is proven.
- **Who:** O is Dots, D is Duet, M is Muse, F is the friend's app, S is the Skydive supervision note.
- **Sources:** the five design notes of 2026-12-15 in this folder. Product claims are theirs and were not rechecked.

## Talking, memory and personality

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 1 | Chat by typing or talking | D O M | Works on live hub | no | WAKEUX-01 |
| 2 | Pick a companion with its own name, personality and voice | O M F | Works on live hub | no | COMPANIONS-APP-01 |
| 3 | Meet and name your assistant at first run, and see that name on alerts | O M | On main | dev hub | ASSIST-NAME-01 |
| 4 | See, edit, forget and export what it remembers | D O M | Works on live hub | no | MEM-EDIT-01 |
| 5 | Use the same conversations from another device's browser | D O M | Works on live hub | no | none |
| 6 | Move playing media to another screen | D O M | On main (a browser is a screen and takes Play on another; not opened on screen yet) | no | HANDOFF-01 |
| 7 | Keep everything in one single ongoing conversation | D O | Not planned (alerts get their own chat so mail text never mixes in) | no | row 19 of gap note |

## Speaking first and working alone

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 8 | Get a morning note about mail and calendar, only when something changed | D M | On main (the switch and unattended runs are live; the fix that stops a mail's own words wiping the note is not. Household model: spoke when needed 16 of 18, stayed quiet when nothing needed it 12 of 18; no real account tried) | settings only (dev hub) | MN1, HEARTBEAT-01 |
| 9 | Get the morning note on the phone through Telegram (adults) | D M | On main (goes out with the note; never tried on a real Telegram chat) | settings only (dev hub) | owner decision 2 |
| 10 | Be told when someone replies to mail you sent | O D M | Partly (live; app-password mail accounts, no Microsoft; never tried on a real account) | settings only (dev hub) | PA1, PA2, PA5 |
| 11 | Read a short summary of that reply, on screen or on the phone | O | On main (adults; on the household model a bench summary named the ask 9 of 9 times; no real account tried) | no | PA4, gap note steps 3 to 5 |
| 12 | Mute a thread or sender, or choose alert or digest | O D | On main (mute a conversation or a sender from the alert; alerts as they arrive or once in the morning) | dev hub | PA3, PA6 |
| 13 | Let an admin allow reply alerts for a child or teen | O | Works on live hub | no | access.reply_alerts |
| 14 | Be warned about other things it spots, such as a calendar clash | D O M | Partly (on main: calendar clash alerts; follow-ups on things you said are not started) | no | OPENLOOP-01 and none |
| 15 | Schedule a task in words that it runs on its own | D O | On main (a Tasks screen and a result alert; unattended runs are approved on the live hub. On the household model 8 of 9 bench tasks answered, with a fix that is not live yet; no live run watched) | dev hub | SCHED-02, ST2 |
| 16 | Set reminders, timers, alarms and device routines | D M | Works on live hub | no | ASSIST-REMIND-01, schedules |
| 17 | Be followed up on something you said you would do | M O | On main (an adult's written commitment is noted in the background and the morning note offers a reminder; not opened on screen) | no | OPENLOOP-01 |
| 18 | Hand it a task that runs for days | D O M | On main (from the Errands screen: look up, compare, ask, finish; not from Chat on a hub with all media tools on) | no | ERRAND-01, PROJ-TOOLSTEP-01 |
| 19 | Ask it to watch a price | M | On main (price screen and hourly check; needs an adult owner; screen checked at both widths, no real page watched yet) | no | PRICEWATCH-01 |
| 20 | Get a phone or browser alert outside the app (Telegram, browser alerts) | D O M | Works on live hub | no | NOTIFY-OUT-01 |
| 21 | Get push alerts through a self-hosted Bark server | O M | Not started | no | NOTIFY-BARK-01 |
| 22 | Message it like a contact from a chat app and get answers back | M | On main (off by default; adults only, no tools or household facts; not tried with a real bot) | no | GATEWAY-01 |
| 23 | Use it inside WhatsApp, Slack or Teams | M O | Not planned (sends family content through a third party) | no | gap verdict 13 |
| 24 | Call it, or have it call you | D O | On main (with the switch on, Home rings for a reminder or the morning note while it is open; ring seen on screen, Answer not tried with voice) | no | gap row 14 |

## Accounts, actions and safety

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 25 | Connect mail, calendar and contacts to read, send and organize | D O M | Partly (screens are live; no real account has ever been proven) | no | LIVE-ICLOUD/GOOGLE/MS-01 |
| 26 | Add other apps and services as connectors | D O M | Partly (on main: add, test and remove an Uptime Kuma under House settings; no other service) | dev hub | AGENT-SVC-01 |
| 27 | Choose from thousands of connectors | D O | Not planned (a household needs about a dozen that work) | no | gap verdict 9 |
| 28 | Add skills and plugins | D O | Works on live hub | no | SKILLS-PAGE-02 |
| 29 | Approve or refuse a sensitive action before it happens | D O M | Works on live hub | no | ASSIST-BRAKE-01 |
| 30 | Undo an action it took | M | Works on live hub | no | ACTION-UNDO-01..03 |
| 31 | Set rules for what it may do without asking | M D | On main | dev hub | ASSIST-SETTINGS-01 |
| 32 | See one page of all work: running, waiting, done | M O | On main (running, waiting, done, stop for a running job, and household job counts for owners and admins; errands pause on their own screen) | dev hub | ACTIVITY-01 |
| 33 | Rely on a guard that checks what may leave or act | M D O | Works on live hub | no | tool brake, taint |
| 34 | Know stored sign-ins are used but never shown | M | Works on live hub | no | keystore |
| 35 | Keep chats out of training and ads | M D O | Not planned (nothing leaves the home, so no switch is needed) | no | gap row 21 |
| 36 | Watch a hosted browser and drive it yourself (owner and admin) | D M O | Works on live hub | no | /browser |
| 37 | Have the agent drive that browser while you watch and take over | D M O | Partly (on main: the agent drives, holds changing steps and hands passwords to a person; an adult who is not an admin cannot open the viewer to approve) | no | SC9 |
| 38 | Let it shop and pay | M D | Not planned (an agent that spends is ruled out; errands stop at a cart link) | no | gap verdict 16 |

## Coding sessions

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 39 | Start a coding session and have the agent do real work in a sandbox | F D O M | On main, not live (a real agent wrote a script, ran it and showed the change; a small local model, not the household's) | yes (dev hub, small local model) | CODE-AGENT-01, CODE-SANDBOX-01 |
| 40 | Stop a turn by pressing Escape twice | F S | Works on live hub | no | SC2a |
| 41 | See what it is doing now, how many and for how long | F S | Works on live hub | no | SC1 |
| 42 | Stop a turn and then resume it | F S | Works on live hub | no | SC7 |
| 43 | Stop a turn and keep the messages still waiting | S | Works on live hub | no | skydive decision 3 |
| 44 | Keep waiting messages through a restart | S | Works on live hub | no | SC7q |
| 45 | See the words of a waiting message and take it back | F | Works on live hub | yes (dev hub): words and Take back span the box | C5 |
| 46 | Send a waiting message now | F S | Works on live hub | yes (dev hub) | SC2b |
| 47 | See routine steps folded into one line | F | Works on live hub | yes (dev hub, CODE-UI-04 look) | C1 |
| 48 | See the files each turn changed and open them | F | Works on live hub | yes (dev hub, CODE-UI-04 look) | C3 |
| 49 | Read the diff, undo to a checkpoint, push or open a pull request | F S | Works on live hub | diff yes (dev hub, seeded workspace) | CODE-APP-01 |
| 50 | See a line of help for each mode and which folder it runs in | F | Works on live hub | yes (dev hub): folder, mode and context in one line under the box | C4 |
| 51 | Start a new session here with the same setup | F | Works on live hub | no | N2 |
| 52 | Pick or upload a folder from your own projects folder | F | Works on live hub | yes (dev hub) | H1, H2, H3 |
| 53 | Pick which computer or environment it runs in | F | On main, not live (the pick needs a second environment, which needs a second computer) | no | N1, CODE-UX-02 |
| 54 | Apply the session's changes back to your own folder | F | Works on live hub | yes (dev hub): apply and undo | H-apply |
| 55 | Answer a numbered question from the agent with a key or in your own words | F | Partly (card is live; the agent's question tool is broken on the live hub, fixed on main) | yes (dev hub, real agent) | C2 |
| 56 | See which answer the agent suggests | F | On main, not live (a real agent's question showed "suggests" on its pick) | yes (dev hub, small local model) | AV3 |
| 57 | Be asked to review something while the agent keeps working | F | Partly (card is live; the agent's review tool is broken on the live hub, fixed on main) | yes (dev hub, real agent) | W2-I |
| 58 | See the exact command or path before allowing it, once or for the session | F S | Works on live hub | yes (dev hub, above the box) | SC4 |
| 59 | See and remove what a session may do without asking | S | Works on live hub | no | SC5 |
| 60 | Get an alert when a session needs you or is done | F S | Works on live hub | no | CODE-NOTIFY-01 |
| 61 | Tap the alert to land on the waiting card; see why each session waits | F S | Works on live hub | no | SC8, CODE-UX-03 |
| 62 | Open a long session fast and load earlier messages | F | Works on live hub | no | F3 |
| 63 | Step through a record of everything a session did | S | On main, not live (Previous and Next stepped through a real run, and Undo removed its file) | yes (dev hub, small local model) | SC6 |
| 64 | Open a live terminal in the sandbox | F S | On main, not live (Home pins a Stack with it; the live hub needs a ship and its sandbox image rebuilt with tmux) | yes (dev hub) | T1 to T4 |
| 65 | Use the agent's own terminal interface, with one driver at a time | F S | On main, not live (the agent's own screen answered and Chat sent again after leaving; the lock and copy-back to the transcript are not checked or built; the live Stack needs its next install) | yes (dev hub, small local model) | T5, SC3 |
| 66 | Run a session on another computer | F S | On main, not live (hub pairing and channel plus a macOS helper; tested with stand-ins only, not against a real hub or a second computer; no installer or signed release) | no | safety note approved |
| 67 | Keep a session going in a terminal on your own computer | F | On main, not live (the menu downloads the transcript; patch tested with git only; no OpenCode run continued from a copy) | yes (dev hub, menu) | CODE-ATTACH-01 |

## Voice and character of the coding agent, and reading

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 68 | See the agent speak as your companion, with plain mode names | F | Works on live hub | name only (dev hub) | AV2, AV6 |
| 69 | Get an agent that narrates, admits mistakes and ends with a next step | F | On main, not live (a real reply told what failed and ended with a next step) | yes (dev hub, small local model) | AV1 |
| 70 | Get the companion's tone in coding replies | F | On main, not live (off by default; the companion's voice reached the model and it sounded mildly friendly; blind test not run) | yes (dev hub, small local model) | AV4 |
| 71 | Have it remember notes about a project between sessions | F | On main, not live (a real agent saved a note and a new session repeated it; the tool fix is needed) | yes (dev hub, Notes tab) | AV7 |
| 72 | Have a reply read aloud as one whole clip in Chat | F | Works on live hub | no | chat Speak |
| 73 | Hear it sentence by sentence with pause, previous, next and stop | F | Works on live hub | no | R2, R3, R4 |
| 74 | Hear coding replies in your companion's voice | F | On main, not live (tests only; hearing it needs a person) | no | AV5 |
| 75 | Find text in a chat, with next and previous | F | Works on live hub | no | Command F |
| 76 | Find in Code too, with every hit counted and marked | F | Works on live hub | yes (dev hub, pinned, hits marked and counted) | F1, F2 |

## Desktop control (Skydive)

| # | A person can | Who | Status | Seen | IDs |
|---|---|---|---|---|---|
| 77 | Let it see and act on your whole desktop | S | Partly (on main: one listed window captured, a click or typing, each allowed at that computer, adults only; 10 helper tests pass with fakes, never run on a real screen; the hub and the model cannot ask for it, no picture leaves the computer, no whole-desktop view) | no | desktop control review, RULES D1 |
| 78 | Have it draw on your screen | S | Not planned (not possible from a web page) | no | skydive row 3 |
| 79 | Speak a request to a coding session | S | On main, not live (a synthesized sentence became text on a dev hub; a real microphone needs a person) | yes (dev hub) | skydive row 15 |
| 80 | Let a risky step go ahead after a short pause | S | Not planned (a click is stricter and stays) | no | skydive conflict 4 |

## Seen on a dev hub (2026-12-19, demo household, code at `origin/main` plus the Connections copy fix)

Opened in the built-in browser with the demo household. Dev hub only, nothing on the live hub. Seeded rows and local stubs stand in for real services.

| Slice | Seen | Not seen |
|---|---|---|
| 7 Made for you page | Empty state; two seeded items at desktop and 390 | An item made by a real run |
| 8 Preset tasks | Five buttons fill the form, nothing saves until Save; desktop and 390 | A saved preset running on a schedule |
| 9 Draft a reply | Button fits at 390; a tap opens chat and sends the request | A real mail draft: the dev hub has no mail account |
| 10 Call sheet | A seeded finished errand at 390: dial link, hours, script, outcome box | A real errand reaching the finish step through the model; saving an outcome |
| 11 Own-session browser viewer | Owner opens `/browser`; a non-admin adult sees only their own session (not another person's), cannot open a tab or approve another's step | The live picture: the stand-in Stack sends none |
| 12 Needs-you alert | A seeded alert shows "Needs a look" with a link | An alert raised by a real held step |
| 20 Connections (Paperless, Mealie) | Each added and tested against a local stub: "Connected" | A real Paperless or Mealie server |
| Child profile | Nova: `/made` and `/browser` go back to Home, errand, task and connector APIs answer 403, Reminders shows no Tasks or Errands | |

Fixed on the way: Paperless and Mealie shared one sentence; address placeholders looked like a real home network; Draft a reply ran off a phone screen; a needs-you alert showed "Done" with no link; a `?ask=` link left the words in the message box.

Open: after the Draft a reply tap, the model said it had saved a draft for approval, but no draft or approval row existed (the dev hub has no mail account).
