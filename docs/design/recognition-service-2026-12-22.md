---
title: "Recognition service: one call that says what a picture shows (design, 2026-12-22)"
type: reference
audience: developer
---
Every consumer (Frigate events, chat uploads, robots, agents, later cameras) asks one call, `recognize()`, and gets one result: objects, carriers, vehicles and plates, people, packages, a one-line narration, confidence and the models used. Phases 1 to 5 fit the rules as they stood; delivery and plate notices use rules I19 and I20, approved 2026-12-22.

Design note, never published. Status: proposed 2026-12-22, not built, architect has not ruled; rules I19 and I20 owner-approved 2026-12-22. It extends [investigate and identify](investigate-and-identify-2026-12-16.md) (the intake and the know-it-once ladder) and [camera alerts](camera-alerts-2026-12-17.md); it supersedes neither. Model choices: [recognition models decision](recognition-models-decision-2026-12-22.md).

## 1. One call, three doors

The service is a Home capability in `backend/src/lib/perception/recognize.ts`. Models stay in the Stack; shapes go in commons `spec` first.

| Door | Who calls | Gate |
|---|---|---|
| In-process `recognize(input)` | chat upload, robot frame route, Frigate ingest, alert engine | the caller's actor and band |
| `POST /api/perception/recognize` | robots (device token), the app | session or device token; band from the person or the robot's controls |
| MCP tool `recognize` on a new Home MCP server | outside agents on the LAN | an admin-issued scoped token, adult only |

Input, defined once as `RecognitionRequest` in `@maipai/spec`:

| Field | Meaning |
|---|---|
| `media` | `{ jpeg }` bytes, `{ frameRef: { sourceId, at } }` (Home fetches one picture), or `{ eventRef: { frigateEventId } }` |
| `sourceId` | a source from the intake (`robotSource`, `CHAT_UPLOAD_SOURCE`, a camera source) |
| `context` | asker, band, surface (`chat`, `robot`, `camera`, `agent`), `want` (which checks), `deadlineMs`, `learn` (false unless the person said to, rule I8) |
| `hints` | what the source already knows: Frigate label, zones, sub label, plate text and score |

Result, `RecognitionResult`:

| Field | Holds |
|---|---|
| `objects[]` | label, box, score |
| `people[]` | box, `uniform` (a carrier or null), `known` (person id and name, or null), `seenBefore` |
| `vehicles[]` | type (car, van, truck, motorcycle), `carrier`, `plate` (text, score, `known` label or null) |
| `packages[]` | box, `state` (carried, left, taken) |
| `carriers[]` | brand (`amazon`, `ups`, `fedex`, `usps`, `dhl`, or a taught brand), where seen (uniform, vehicle, package), `via` |
| `narration` | one line built from the fields above by a template, for example "An Amazon driver is at the front door with a package." |
| `confidence` | 0 to 1 for the narration as a whole |
| `tiers[]` | each check run: tier, model, milliseconds |
| `withheld[]` | what a gate removed and why (a child's band, a private screen) |

The vision model never writes `narration` or any notice text. It fills fields; a fixed template turns fields into words. So it cannot name a person the face check did not name, and rule I6 wording stays in code.

## 2. The ladder, cheapest first

The service runs the know-it-once ladder (investigate section 4) and stops when `want` is answered and confidence is at least 0.8.

| Tier | Check | Cost |
|---|---|---|
| 0 | Hints from the source: Frigate's label, zones, sub label, plate | free |
| 1 | Same picture as last time (hash), same object in the same spot | under 5 ms |
| 2 | Detector: Stack look (YOLOX) for people and vehicles, plus the open-vocabulary detector for package and delivery van | about 100 ms |
| 3 | Targeted, on crops only: faces on person boxes (hub, YuNet and SFace), plate text when tier 0 gave none, carrier question on person and vehicle crops | about 300 ms each |
| 4 | Vision model scene pass, only when confidence is under 0.6 or a person asked | 1 to 3 s |

Target for a Frigate event: a result within 2.5 s of the first usable snapshot, median, on the hub alone.

## 3. What is remembered

| Memory | Kept | Rule today |
|---|---|---|
| Faces | prints of household members, people met at home, unnamed faces for 30 days | I4, I12, I13 |
| Logos and carriers | brand name plus shape words (`logoMark.ts`); the five carriers ship as built-in words, no pictures | I2 logo memory |
| Plates | normalized text, a label ("Sage's car"), an optional owner, kind (household, visitor, service), first and last seen, count; encrypted like a face print | I20 |
| Recurring visitors | counts per carrier per camera per hour of day ("UPS usually comes between 2 and 4") | I20 |

Frames, crops, snapshots and the evidence list stay in memory and are dropped when the result returns (I2). Home is the one store: Frigate's own face library and `known_plates` stay empty, and Frigate's generative descriptions stay off, so there is one narrator.

## 4. The Frigate path

1. Home subscribes to the household's MQTT broker (address in one household key, LAN only): `frigate/events` for new, update and end, and `frigate/tracked_object_update` for plate and description updates.
2. On `new` or a better `update`, Home fetches one picture from Frigate's `latest.jpg` for that camera, or reads the retained `frigate/<camera>/<label>/snapshot` message, in memory.
3. It calls `recognize()` with the event's hints. Frigate's plate text wins over Home's own reading.
4. The result goes to the alert engine (section 5) and to a ring of the last 50 results held in memory for the `camera_events` tool and the rule preview. A restart empties it.
5. After a broker reconnect Home reads `/api/events` once to catch events it missed. A real broker on Frigate 0.18.4 is checked in phase 3, since the payload fields above are from earlier versions.

The existing `frigateEvents.ts` repeat hold becomes the engine's cooldown.

## 5. The alert engine

A rule is a `CameraAlertRule` record in `spec`, stored as household settings, edited by an admin only. Evaluation is one pure function, `evaluate(rule, result, state, now)`, returning send or hold and the reason.

| Field | Values |
|---|---|
| `cameras` | camera source ids, or all |
| `match` | person, known person, unknown person, vehicle, known plate, unknown plate, package left, package taken, carrier (with a brand list), animal |
| `zones` | Frigate zone names, or any |
| `when` | days and hours, and home mode (away, home, any) |
| `minConfidence` | default 0.7 |
| `cooldown` | seconds, per camera, per rule or per tracked object; default 10 minutes per camera |
| `recipients` | adult person ids; never a child or teen (camera alerts gate 3) |
| `channels` | in-app, Telegram, Bark, robot (spoken through the I17 offer gates) |
| `wording` | the template id; the narration line by default |

Quiet hours hold every rule except safety sounds and an admin's away watch, as camera alerts gate 5 says. The settings page is Settings, Notifications, Camera alerts: a list of rules with a switch each, an editor sheet built from kit form primitives, and "Test against recent events", which runs `evaluate` over the in-memory ring and shows which would have sent.

## 6. Rule conflicts and how they were settled

Measured against [RULES.md](RULES.md). Jesse approved I19 and I20 as proposed on 2026-12-22 ("approve I19 and I20"); both are now in RULES.md.

| Wanted | Blocked by | Settled by |
|---|---|---|
| Carrier, vehicle and package notices | camera alerts section 2: "cars, pets or parcels are not offered", I15 lists only person, baby, care and sensor notices | I19 (approved): an admin may turn on delivery, vehicle and package notices from a camera an admin added, fixed template wording |
| "Amazon driver" text by Telegram or Bark | I5: words describing a person never leave the home; camera alerts: in-app only | I19 (approved) also lets a carrier or vehicle line, never a face or name, go to the channel the admin picked |
| Plate memory, visitor counts | I2 lists only face, logo and thing memory | I20 (approved): plate memory and visit counts, encrypted, admin can see and forget |
| Frigate that records | camera alerts row 6 asks for recording and snapshots off | none needed for Home: Frigate's recording is Frigate's; Home still writes no frame (D8). The row is reworded |

Phases 6 and 7 are unblocked. Person, baby and care notices keep the in-home limit of camera alerts.

## 7. Build order and failing-first proofs

Each test is written first and must fail on today's `main`.

| Phase | Builds | Proof |
|---|---|---|
| 0 | `RecognitionRequest`, `RecognitionResult`, `CameraAlertRule` in commons `spec` | `bun test recognition-shape` in commons validates a Frigate, chat and robot fixture |
| 1 | `recognize()` with tiers 0 to 3 for objects and faces, template narration; chat upload and robot frame route call it | `bun test tests/perception/recognize.test.ts`: an enrolled fixture face is named, nothing is written to disk, `tiers` lists each model |
| 2 | Carrier check and package detector | `bun test tests/perception/recognizeCarrier.test.ts` (fake vision answers "ups" gives a UPS carrier, "unsure" gives none); `bun scripts/bench/carriers.ts --verify`: 90% precision on 40 public photos, at most 5% false carriers |
| 3 | MQTT ingest with catch-up, cooldown | `bun test tests/perception/frigateMqtt.test.ts`: an in-process broker replays a recorded 0.18.4 payload with a plate; one result, one hold |
| 4 | Alert engine and its settings page | `bun test tests/perception/alertRules.test.ts` (camera, zone, hours, cooldown, recipient table); `bash scripts/verify.sh ui` on the page |
| 5 | HTTP route and Home MCP server | `bun test tests/perception/recognizeRoute.test.ts`: a robot token gets a result, a child's band gets no names, the MCP tool refuses without a token |
| 6 | Plate memory (I20), visit counts, delivery notices | `bun test tests/perception/plateMemory.test.ts`: plate text absent from the database file bytes, forget removes it |
| 7 | Vision fallback and speed | `bun run bench:recognize-latency -- --verify`: median under 2.5 s for the Frigate path |

## Supersedes

Nothing. It adds the shared call and the rule model; camera alerts now points to section 5 for delivery, vehicle and package notices.
