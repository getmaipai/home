---
title: "Companion presence: who decides when Home notices, helps and speaks first (design, 2026-12-17)"
type: reference
audience: developer
---
The human behavior of perception (what is interesting, when to speak up, how to say it) belongs to the Home companion, in chat and through a robot. An admin's settings decide what is permitted, plain code decides whether to speak now, and the companion supplies the manner. Proposed; nothing is built.

Design note, never published. Status: proposed 2026-12-17 from the owner's direction that companions drive bot and chat behavior; the architect has not ruled. It gathers the behavior sections that were in [perception](investigate-and-identify-2026-12-16.md) and [attention and the body](robot-attend-and-scan-2026-12-15.md). Build order and proofs: [perception delivery plan](../plans/perception-delivery-2026-12-17.md).

## 1. What a companion is today

Checked in the Home code, 2026-12-17.

- A companion is a package with a `companion` block in its manifest, or one a household made. The block holds a persona: name, backstory, interests, speech style, voice and look.
- A person picks one (`persona.active_id`). An admin assigns one to a robot (`robot.companion.id`), and it then shapes that robot's spoken turns.
- Written adult chat gets no companion voice. Rule 14 makes the voice a per-request mechanism, never prompt prose.
- No companion field or code covers attention, interest in what is seen, or speaking first.
- Home's offer system (`robotOffers.ts`, INITIATIVE-01) has its gates built, but no code ever creates an offer, and `robot.initiative.allowed_here` is off by default.

So the companion layer for perception is new work. It needs a shape in commons `spec` first.

## 2. Three deciders

| Question | Decided by | Never by |
|---|---|---|
| May this device see or listen? Which scenario runs? Who is told? | an admin's settings, under RULES.md | a companion or a model |
| Speak now, or stay quiet? | plain code: the offer gates (may-address, quiet hours, a call in progress, the hourly limit, back-off) | a model |
| Which permitted mode to prefer, what is interesting, how often to make a social remark, the words | the companion | |

A companion never widens a permission. It cannot turn on a camera, change who is told, raise an age band or skip a gate. Two companions on the same robot differ in manner only.

A model writes the words of a remark. It never decides whether to interrupt.

## 3. The presence block

Proposed addition to the companion's persona in commons `spec`. It is data that code reads, not prompt text.

| Field | Values | Effect |
|---|---|---|
| `attention` | one of the [attention modes](robot-attend-and-scan-2026-12-15.md#7-modes) plus a pace (calm, normal, lively) | the profile Home sends to the robot's scorer |
| `interests` | the persona's existing list | raises the interest score of matching things and picks social remark topics |
| `remarks` | none, rare, some | the ceiling for social remarks, under the household's own limit |
| `helps` | quietly, readily | how soon it speaks up about a mistake during a task |

A companion without the block gets the defaults: Company mode at a normal pace, rare remarks, readily. A robot with no Home runs the default profile from commons `bot-host`.

In chat there is no camera. The block there shapes only how a companion talks about a picture or video a person uploads.

## 4. Helping in a conversation

Asked "how do I make a cake?" while you hold the salt, the robot should answer and also speak to what it sees: "Is that salt? The cake takes a pinch. If you meant it as the sugar, swap it." It asks, since salt and sugar look alike and only a label settles it.

| Level | What happens | Rule state |
|---|---|---|
| With the question | one look goes with the ask and informs the answer | allowed (R1 to R3); the robot already sends a picture on an ask |
| While you work | "help me bake this" starts a session: it looks now and then and speaks when a step is about to go wrong | waits on draft D4 |
| Uninvited | it notices and comments with no task asked | interactive mode, below |

A session ends when the task does, when told to stop or after a set time. It interrupts only for a mistake that matters or a danger, never to narrate.

## 5. Interactive mode: speaking first

Turned on by an adult ("keep me company"), after an admin has allowed it for the device, the robot may start a remark as someone in the room would. It waits on draft D9, and on D4 for remarks during a task.

| Reason to speak | Example | When |
|---|---|---|
| Danger | a hand near heat, a pan left on | at once, over anything but another safety line |
| Mistake in a task you asked about | salt going in as the sugar | at the next gap, before the step is done |
| Useful | the dog is eating something off the floor | at a gap |
| Social | "Nice dinosaur shirt. Do you have a favorite?" | rarely, when you are free and nothing else is going on |

Manners, so it behaves like a person and not a narrator:

- Never talk over someone, a call or a show being watched, except for danger.
- A social remark comes at most a few times a day and never twice about the same thing.
- Ignored or told "not now", it backs off. "Stop" ends the mode.
- When unsure, ask ("Is that salt?") or stay quiet.

What it may never remark on is enforced by what can start a remark, not by filtering words afterward. A remark starts only from an object, a pet, printed words, a sound or a timer. A person's body, weight, age, health, mood or dress never starts one, and a remark about a shirt names what is printed on it. Nothing from a private screen starts one. With others present it says nothing private, including anything read from printed mail or documents. A doorbell, knock or safety sound never starts a spoken remark or offer (A5).

Whoever is listening to a proactive turn is treated as an unknown speaker at the child band (A3), so every remark is safe for a child to hear. The counts are first values, set from how often people answer.

## 6. Scenarios

A scenario is an admin's setting: one attention mode, a set of things to notice, and who is told. It is not a companion choice, because it decides who receives notices.

| Scenario | Mode | Noticed and told | Rule state |
|---|---|---|---|
| Hang out, be a buddy (default) | Company | nothing is sent | movement beyond faces and speakers waits on D1 |
| Away, keep watch | Watch, with sound listening | owners: glass break, smoke alarm, siren, shouting, a person seen | sounds are A5; a person seen waits on D5; running through quiet hours waits on D5 |
| Companion for a senior with dementia | Company at a calm pace, staying with the person | a named carer: shouting or smoke; later stillness, night wandering | a carer who is not an owner waits on D6; stillness and wandering wait on D2 and D5 |
| Baby monitor | Watch on the crib, never losing interest | parents: crying | crying waits on D5; live video to a phone is not designed |

A scenario is offered only where the abilities it needs are present, read from the shared capability registry in commons `bot-host`. A new ability name goes into that registry first.

## 7. Noticing how a person is

Proposed. The robot notices signs and says what it saw. It does not diagnose.

| State | Signs | How far to trust it |
|---|---|---|
| Asleep | lying or slumped, still for minutes, a quiet room | a guess, fine for going quiet |
| Hurt or needs help | was upright and is now lying and still, a cry, "help", no answer when asked | misses many and raises false alarms; ask first, then tell a carer |
| Feelings | voice tone and words only | weak; used only to soften how it talks, never reported, never read from a face |
| Not breathing | none | never claimed |

On a worrying sign it asks "Are you okay?". No answer, or a call for help, goes to the named carer. Speaking first waits on D9, the notice on D5 and D6, and any posture kept between looks on D2. Crisis resources and answers to a call for help stay as the safety standard requires.

Posture comes from the pose bench in [perception, section 11](investigate-and-identify-2026-12-16.md#11-actions-and-posture-over-time). A fall read from drop speed and torso angle, as one outside suggestion proposed, needs a camera stream and does not work from a robot's single pictures.

**Sensors first for care.** A door opened at night, a door left open and a stove left on are sensor facts that Home Assistant already reports to Home. They are more reliable than a camera and need no picture. Care rules start from those. Camera signs such as pacing come later, if at all.

**Breathing.** Home does not offer it. A moving camera, in the dark, looking at a person under a blanket cannot be relied on. The US FDA [warns against unauthorized infant monitors](https://www.fda.gov/medical-devices/safety-communications/do-not-use-unauthorized-infant-devices-monitoring-vital-signs-fda-safety-communication) that measure vital signs, camera ones included. For that need, use an authorized medical device with its own alarm.

## 8. Limits in every scenario

- A robot is not a smoke alarm, a fall detector, or a medical or baby safety device. The setting's text says so.
- It never reports that someone is safe.
- It can miss things when it is asleep, unpowered, offline from Home or facing the wrong way.
- An adult turns a care scenario on. A child's device or a guest never turns listening on (A2), so a robot set up as a baby's own cannot listen.
- Consent of the person being looked after, or their guardian, is not yet designed. No care scenario is built before it is.

## 9. Stock and the three brains

The MaiPai Agent is not a level: it is what enables everything beyond stock. With it, a person picks a brain, named as commons `bot-host` names them. The cells are intent, not tested.

| Ability | Stock | MaiPai Mini AI | Your own model | MaiPai Home AI |
|---|---|---|---|---|
| Follow faces | yes (Pollen's) | yes | yes | yes |
| Natural attention, modes | no | default profile | default profile | the companion's profile |
| Name people and things, read, titles | what Pollen's apps do | what its small models can | what your model can | yes |
| Companions, scenarios, household memory, telling an owner or carer | no | no | no | yes |

MaiPai Mini AI and your own model run in MaiPai Local, which is not available yet. Features are built in Home first, and a bot without Home gets only what the shared `bot-host` code carries.

## Supersedes

Nothing. It replaces sections of the two notes named at the top, which now point here.
