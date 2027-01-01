---
title: "Smart home through bots: bot permissions, area camera questions, asked-for alerts (design, 2026-12-31)"
type: reference
audience: developer
---
Home already controls Home Assistant per person, looks through one camera, and sends admin-made Frigate alerts. This note adds three things: permissions a bot holds itself, one question answered from every camera in an area, and alerts a person asks for that never repeat.

Design note, never published. Status: proposed 2026-12-31, nothing built, owner decisions answered (section 7); the six rule sentences of section 5 were owner-approved on 2026-12-31 and land with SHB-00. Revision 3 follows the owner's answers and the architect's two rulings (SMART-HOME-BOTS-CAMERAS-01). It extends [smart home controls](smart-home-controls-2026-11-06.md), [camera alerts](camera-alerts-2026-12-17.md), [recognition service](recognition-service-2026-12-22.md) and [robot notices](robot-notices-2026-12-20.md). Owner's ask, 2026-12-31: bots get integrations with read or read and write permission, per person and per bot; ask about the driveway and have all four driveway cameras checked; alerts for a car entering or a person present, with no repeats.

## 1. What exists today (read in code, 2026-12-31)

| Piece | Code | State |
|---|---|---|
| Per-person see, control and confirm on an area or an item, sensitive classes, connector instances | `lib/house/access.ts`, `lib/grants.ts`, `house.*` grant actions | built; the grant subject is a person only |
| The house tool, service calls, undo, schedules | `lib/house/tool.ts`, `act.ts`, `scheduleTool.ts` | built; never proven on a real Home Assistant (HOUSE-05 open) |
| Default-deny floor | `lib/house/floor.ts` | written, no caller (HOUSE-FLOOR-01) |
| Look through one camera an admin added | `lib/perception/cameraSource.ts`, package `look_camera` | built; adults only; cameras are a flat list with no area |
| Questions about past camera events | `lib/household/cameraEvents.ts` | built; adults, written turns only |
| Frigate events to `recognize()` to alert rules | `lib/perception/frigateMqtt.ts`, `alertRules.ts`, `/api/camera-alert-rules` | built; admin-made rules; cooldown per camera, in memory; home mode fixed to "home" |
| Notification channels in-app, Telegram, Bark, robot | `lib/notifications.ts`, `robotNotices.ts` | built; the robot channel reaches only robots owned by the recipient |
| Speaker on a robot | `lib/turnContext.ts` | built; an unknown speaker gets nothing from the house tool |

Two more facts decide the shape. `lib/turnMachine/toolGates.ts` offers the house tool on no robot or spoken turn today. Rule R5 says recognition "never raises an age band or authorizes an action", so this design never leans on a voice match: a bot acts on its own permissions.

**Reuse check (principle 6).** Home Assistant's own permissions are per Home Assistant user, with no per-device or per-speaker scope, so they cannot carry a bot's permissions; one token stays, and Home decides. Frigate's own review alerts and its Home Assistant notification blueprint repeat per camera and know nothing of who asked or which bot speaks, so Home's built rule engine is extended instead. Frigate's object tracking, zones and stationary detection are reused as they are; Home adds no tracker. Nothing here needs a second system: each gap below is an additive field or one pure function on what is built.

## 2. A bot holds its own permissions

Owner's direction, 2026-12-31: "we are giving bot user permissions" and "do it like alexa". A bot is a permission holder, as a person is. An admin gives each bot read, or read and write, on chosen items, and the bot uses them for whoever speaks to it. No voice recognition is involved, so rule R5 is untouched: recognition still authorizes nothing.

**Where it is stored.** A Grant row requires a person, so a bot's permissions are two device-scoped settings beside the other robot keys (spec `keys.json` first): `device.house.see` and `device.house.control`, each a list of the same targets grants use (an area or an item, per connector instance), read through the one grant-target normaliser. No new permission store, no new vocabulary. "Read" is the see list; "read and write" adds the control list. Cameras are see only.

| Who and where | May do |
|---|---|
| Anyone speaking to a bot | what that bot's lists allow, and nothing else; being recognized adds nothing |
| A signed-in person in the app or chat | what that person's grants allow, as built |
| A newly paired bot | nothing; every integration starts off (owner, 2026-12-31) |

The check is one pure function, `deviceAccess(device, entity, level)`, used by `houseAccess` before its unknown-speaker refusal when the turn comes from a bot. `toolGates.ts` builds the bot's entity list from it, so the model never sees an item the bot cannot use (rule 1), and the call checks again.

**Doors, locks, garage and alarm, as Alexa does it.** If an admin put the item on the bot's control list: locking, closing and arming work by voice after a spoken yes. Unlocking, opening and disarming are off for every bot until an admin turns on "Unlock by voice" for that bot and sets a spoken code of four to eight digits. The code is hashed like a PIN, never shown, checked before the model runs, and never kept in a turn record, a model prompt or a log (rule 6a), and three wrong tries pause it for five minutes.

**A child's or guest's robot.** An admin cannot give it a lock, the unlock switch or a camera. Lights, switches, media and scenes are the admin's pick.

**Scenes, schedules, server.** A scene runs on a bot only when every item it sets is on that bot's control list. A bot makes no schedule and never reaches server control.

**Shared screens.** A TV, overlay or pod is a device and gets the same two lists. Settings, House, Access shows one column per person and one per device over the exposure list.

**Other integrations.** Frigate and later connectors use the same two device keys, so each bot has one screen: each connector off, read, or read and write, then the items.

**Loose names (owner, 2026-12-31).** "Turn off the ceiling light" names no room and no exact device. The steps:

1. The bot's room. A device row already carries an area. If it is empty, the bot asks once, "Which room am I in?", matches the answer to a Home Assistant area (its names and aliases), and stores the area id with the words the person used as that bot's own name for the room. "You are in the office now" changes it.
2. Home Assistant matches. Home sends the sentence to Home Assistant's own sentence matcher in parse-only mode, with the bot's area as context, and gets back the intent and the matched entities. Home Assistant acts on nothing in this step. Its names, aliases and areas stay the one definition of what a device is called.
3. Home acts. Home keeps only matches on the bot's lists and runs the change through the built `act.ts`, so permissions, the spoken yes for locks and Undo all apply.
4. No clear match. With none, the bot asks one question that says what it looked for: "I did not find a ceiling light in the office. Which light do you mean?" With several, it offers at most three by name. A second miss ends the turn with what the person can say next.

Reuse check: Home Assistant's Assist matcher already does loose-name and area matching, so Home builds none. Its parse-only websocket call is unverified against a real instance (SHB-07 checks it first); if it is missing on the installed version, the chat model picks from the bot's own entity list with the room marked (rule 1), and the same clarifying question applies.

**Bot-neutral.** The hub decides everything; a bot sends the turn and plays the answer. Commons `bot-host` gains nothing for this. A bot with no hub has no smart home.

## 3. One question, every camera in an area

**Cameras get an area.** The camera list (rule I7) becomes records: source (a Home Assistant camera entity or a Frigate camera name), label, and area. A Home Assistant camera takes its area from the area registry; a Frigate-only camera gets one from the admin. "Driveway" resolves to every camera in that area.

**The look.** `look_camera` gains an `area` argument. Home fetches one frame from each camera in the area at the same time (at most 8 cameras, 5 seconds each), from Frigate's latest picture when the camera is in Frigate, otherwise from Home Assistant's camera proxy. Each frame goes once to `recognize()` and is dropped (R1, I2). The answer says what each camera shows and names any camera that did not answer: "Three driveway cameras show nothing moving. The one by the garage shows a person near a white SUV. The side camera did not answer." Overlapping cameras may show the same person, so the answer never adds counts across cameras.

**Earlier today.** "Was anyone in the driveway this afternoon?" goes to the built camera events tool, which gains the same `area` argument and is offered on a bot whose see list holds those cameras.

**Who may ask.** In the app, an adult with `house.see` on each camera, as built. At a bot, anyone, when an admin put those cameras on that bot's see list. A camera the asker or the bot may not see is left out without comment. A bot names no person aloud and describes nobody by how they look (R3); it says "a person".

**Speed.** The bot plays its thinking tone at once. Target: an answer for four cameras in under 5 seconds, measured on the live hub before it is called done.

## 4. Alerts a person asked for, with no repeats

**One engine.** The built `CameraAlertRule` gains additive fields: `areas`, `trigger` (`entered` or `present`), `owner` (the person who asked, or none for an admin's household rule), `rearm_seconds`, and `speak_on` (device ids). No rule exists until someone makes one.

**Making one.** As with Alexa, alerts are made in the app, never by speaking to a bot. Any adult makes their own in chat ("Tell me when a car pulls into the driveway") or in Settings, on cameras they may see (owner, 2026-12-31). Home reads the rule back before saving. A person sees only their own rules; an admin sees every household rule and a count of the rest (rule 6a).

**No repeats, four layers.**

1. One alert per tracked object. Frigate gives each object one id for its whole stay. A rule alerts once per id, when a moving object first enters the rule's zone. A parked car keeps its id and never alerts again.
2. One alert per area. Cameras in one area share a key, so the same car passing four driveway cameras within 90 seconds is one alert.
3. Left and returned. After an alert the area counts as occupied for that rule. It re-arms when no matching object has been there for `rearm_seconds` (default 10 minutes, as camera alerts gate 6). A car that leaves and comes back an hour later alerts again.
4. Restart. On start Home reads Frigate's in-progress events and marks them told, and each notification carries the rule and object id as its repeat key, so a restart or a reconnect sends nothing twice.

A rule may skip the household's own plates and people seen in the last few minutes (plate memory I20, the built walk-in filter).

**Telling.** The line is fixed template wording from recognized fields ("A car pulled into the driveway."), never model-written (I19). It goes to the asker as a notification, and is spoken once on each bot in `speak_on` through the robot notice path (N1): held for quiet hours and calls, said when someone is there, otherwise left as the notification. The bot says the fixed line itself; the companion does not rewrite it. A spoken line names no person: "Someone is in the driveway." A person alert may fire while people are home, as Alexa announces a person at a camera. The rule's owner picks the bots, from bots whose see list holds that camera.

## 5. Rule changes this needs

The owner's direction ("do it like alexa", "we are giving bot user permissions", 2026-12-31) decides the behavior. Each change below is one sentence in `RULES.md`, landed in slice SHB-00 once the owner has read the six sentences, and the architect rules again after that (its ruling on revision 3: NEEDS-RULE-CHANGE, nothing else open). R5 and I12 do not change.

| Rule | Today | Change |
|---|---|---|
| Rule 0 | an unknown speaker "is judged at the child band for every effect" | add: on a bot, house and camera actions follow the permissions an admin gave that bot, whoever speaks; unlocking, opening and disarming also need that bot's spoken code; what a bot plays or says stays at its controls band |
| Rule 1 | "Locks, garage, alarm and cameras are adult only" | add: except through a bot an admin gave them, under rule 0's sentence above |
| I7 | a camera "follows the same data rules" | add: anyone at a bot an admin gave that camera may ask what it shows |
| I15 | a person alert only "while the home is meant to be empty", shown in the app | add: a person at a camera an admin added, at any time, for an adult who asked, and spoken by a bot in fixed words |
| I19 | "an admin may turn on"; recipients are "adults an admin names" | add: an adult may make such an alert for themselves on a camera they may see |
| N1 | "its companion writes it" | add: a camera notice is said in its fixed wording |

Privacy: no new outbound connection. Home Assistant and Frigate are on the home network; the privacy rows that exist cover commands and camera reads.

## 6. Slices

| Id | Builds | Failing-first proof |
|---|---|---|
| SHB-00 | the six rule sentences of section 5 in `RULES.md`, owner-approved, with the architect's ruling | the full check under the machine lock |
| SHB-01 | spec: the two device keys and the unlock switch; camera source record with area; the alert rule fields. One commons tag | a spec fixture test for each shape |
| SHB-02 | `deviceAccess` in `houseAccess`; `toolGates.ts` offers the house tool on a bot turn through it; the per-device columns in Settings, House, Access | table test: a bot with a list, without one, a child's robot refused a lock; a bot turn with no list is offered no house tool |
| SHB-03 | lock by voice with a spoken yes; "Unlock by voice" with its spoken code | unlock refused with the switch off; a wrong code three times pauses it; the code is absent from the database bytes, the transcript and the log |
| SHB-04 | look by area; camera events by area and on spoken turns | four fake cameras, one silent: the answer names each and the silent one; no bytes written |
| SHB-05 | alert engine: areas, entered, area merge, re-arm, restart | a replayed Frigate recording of one car past four cameras gives one alert; leave and return gives two; restart gives none |
| SHB-06 | make, list and stop an alert in chat for the asking adult; `speak_on` through robot notices in fixed wording | a chat ask creates one rule after a yes; a bot turn cannot create one; the line is said once on the named bot and never rewritten |
| SHB-08 | loose names: the room question and its stored name, the parse-only match, the clarifying question, the model fallback | a fake Home Assistant: "the ceiling light" in a bot with a room changes one light; with no room the bot asks first and stores the area id; no match asks once; a match outside the bot's lists is refused |
| SHB-07 | live proof with HOUSE-05: read-only against the real Home Assistant and Frigate, then one light with the owner's yes in the moment | screenshots and a transcript opened and judged |

The robot repo changes nothing; SHB-07 is proven on a real robot.

## 7. Owner decisions (answered 2026-12-31)

- A bot holds its own permissions and uses them for whoever speaks ("we are giving bot user permissions").
- A new bot starts with every integration off.
- Any adult may make their own camera alerts.
- Everything else follows Alexa ("do it like alexa"): lock by voice, unlock only with a spoken code an admin turned on, cameras answered by a bot that was given them, a person announced whether or not anyone is home, alerts made in the app.

## Supersedes

The controls note's "an unknown speaker gets nothing" and the agentic design's "gets no agentic tools at all", for a bot's own lists only. The recognition note's "edited by an admin only" for alert rules, and its robot channel "through the I17 offer gates", replaced by the robot notice path. Camera alerts' "waiting" cue on a robot for a person alert, replaced by the spoken fixed line.
