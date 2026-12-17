---
title: "Camera alerts: which exist and who is told (design, 2026-12-17)"
type: reference
audience: developer
---
A camera alert is a short notice that something was seen or heard. This note says which alerts exist, which are on by default (none), who receives each and what is stored. It covers robot cameras and cameras an admin added (rule I7). Proposed.

Design note, never published. Status: written for PERCEPT-45; architect APPROVED 2026-12-17 after one rejection. Delivery: [perception delivery plan](../plans/perception-delivery-2026-12-17.md). Scenarios: [companion presence](companion-presence-2026-12-17.md).

## 1. Decision

- No camera alert is on by default. An admin turns on a scenario or an alert.
- Alerts are a fixed list in code. A model never adds one and never decides who is told.
- Recipients are chosen by name by an admin, and the default list is the household's owners. The safety-sound alert is the exception: it always goes to every owner.
- Person, baby and care notices stay inside the home: in the app, and as a "waiting" cue on a robot. They never go to an outside messaging service (I5).
- The notice text says what was noticed, in the fixed wording below, and nothing else is stored (rules A1, I15).

## 2. The alerts

| Alert | Needs | Notice text | Recipients | Rules | State |
|---|---|---|---|---|---|
| Safety sound (glass break, smoke or carbon monoxide alarm, siren, shouting) | a robot with `device.ambient` set to continual, not a child's device | "Something may be wrong, check the room." | every owner | A2, A5 | built |
| A person seen while the home is meant to be empty | "Away, keep watch" on | "A person was seen at home." | owners an admin picked | I9, I15 | not built |
| A baby crying | "Baby monitor" on | "Crying was heard." | the parents an admin picked, with the guardian's consent | I15, I16 | not built, needs the consent design |
| Stillness or night wandering of a cared-for person | a care scenario on | "Someone has been still for a long time." or "Someone is up and about at night." | the named carer | I15, I16 | not built, needs the consent design |
| A fall, or no answer to "Are you okay?" | a care scenario on | "Someone may need help." | the named carer | I15, I16, I17 | not built, needs the consent design |
| A person in a Frigate zone while away | "Away, keep watch" on, a camera an admin added, Frigate reporting to Home Assistant with recording and snapshots off | "A person was seen at home." | owners an admin picked | I7, I15 | not built |

A person, baby or carer alert never names a person it recognized. Notices about cars, pets or parcels are not offered: rule I15 does not cover them.

## 3. Gates every alert passes

1. The alert or its scenario was turned on by an admin, who is an adult.
2. A child's or teen's device, or a guest, never turns a camera or listening on for it.
3. A recipient is an adult. A child or teen is never a recipient.
4. A carer who is not an owner receives it only with consent: the cared-for adult's own, or their guardian's. For a child (unsure age counts as a child) only the guardian can give it. It can be withdrawn at any time (I16). Until that consent design exists, no care alert can be turned on.
5. Quiet hours hold every alert except safety sounds and an away watch the admin started (shared limits of I9 to I17). So a fall or night-wandering notice waits until morning. Ringing through would need an owner rule change, and no care scenario should be offered as overnight cover without it.
6. A repeat of the same alert from the same device is held until what caused it has gone for 10 minutes. Safety sounds are exempt and every one is sent, as today. This hold is not built.
7. A notice never says someone is safe or hurt for certain, and the setting's text says the product is not a safety or medical device.

## 4. What is stored

The notice text, its time and its recipient, as for any notification. No frame, audio clip, class label, score or evidence. A camera alert is not a safety-alarm record and never reaches the sensor safety-alarm path.

## 5. Not offered

Breathing detection, naming a stranger, sending a picture or live video in a notice, and any alert a model invents. A later change to any of these is an owner rule change.

## 6. Open

- The consent record for a cared-for person (blocks the baby row and the two care rows).
- Whether a picture may be opened from a notice inside the home network. Not decided; today the answer is no.

## Supersedes

Nothing. It details section 6 of [companion presence](companion-presence-2026-12-17.md).
