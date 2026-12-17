---
title: "Draft rules for perception and attention (2026-12-17)"
type: reference
audience: developer
---
Eleven draft rules would unblock the proposed parts of the perception, attention and companion designs. None is in force: RULES.md changes only with the owner's approval of this wording. A review on 2026-12-17 recommends approving four first, holding three and turning two down.

Design note, never published. Records: [perception](investigate-and-identify-2026-12-16.md), [attention and the body](robot-attend-and-scan-2026-12-15.md) and [companion presence](companion-presence-2026-12-17.md). What each draft unblocks, by deliverable: [perception delivery plan](../plans/perception-delivery-2026-12-17.md).

## Limits every draft keeps

Each is off until an admin turns it on. A minor, a child's device or a guest never turns on a camera or listening for it. Quiet hours and the camera setting still apply, except that safety sounds and an away watch the admin starts run through quiet hours. The robot does not move while held or lying down. Crisis handling, child ratings and gates do not change.

## The drafts

The wording in "Allows" is unchanged from the first draft.

| # | Allows | What you risk |
|---|---|---|
| D1 | A robot or PTZ camera may move on its own to watch people, pets, screens and movement, using positions held in memory | it follows people around a room |
| D2 | A few seconds of frames may stay in memory, with person and object crops, only to describe an action or a fall | short video of people exists for seconds |
| D3 | A robot may run detection and tracking itself on its camera, keeping no picture | the camera is being read all the time it is on |
| D4 | During a task a person asked for, the robot may look again and speak first about a mistake or danger | it interrupts, sometimes wrongly |
| D5 | Named people may be told of a person seen while away, a baby crying, stillness or night wandering, and a fall or no answer | false alarms, and missed events someone relied on |
| D6 | A carer who is not an owner may receive those notices, with the cared-for person's consent or their guardian's | someone outside the owners learns about your home |
| D7 | A crop of a face or logo from published media may be sent to one named service when local matching fails, never from a private screen, a home photo or video, a live person or a child's face | a picture leaves your home, and the service may keep it |
| D8 | A security camera may record to the hub, encrypted, for a set number of days, then delete | footage of your family exists on disk |
| D9 | In a mode an adult turns on, the robot may speak first outside a task: a danger, something useful or a short social remark about what it sees, never about a body, age, health, mood or dress state | unwanted or awkward comments, and it is plainly watching you |
| D10 | Home may keep a voice print for a person met at home, link it to their face print when it sees them speak, and take their name from what is said, with no enrollment, and keep any of it only after that person says yes (for a child, the child's own parent or guardian; unsure age counts as a child). Anyone learned this way may say "forget me". Prints are encrypted, and an admin can see and forget them. Never a voice from a television or a call. A child only with a parent's yes. Recognition only names and unlocks nothing. It narrows A2 and A6 | guests and visitors have voice and face data kept without having signed up |
| D11 | A print of an unnamed face may be held in memory only, for up to 30 days and cleared by a restart, only to say it has been seen before, never who it is (the face twin of A6) | visitors' faces are remembered for weeks without being asked |

No draft allows detecting breathing, naming a stranger, or presenting the robot as a safety or medical device.

## Review notes, 2026-12-17

| # | Recommendation | Reason |
|---|---|---|
| D1 | approve first | the buddy behavior the owner asked for cannot ship without it; following a face and searching for a speaker already exist |
| D3 | approve with D1 | the robot already finds faces this way; the draft makes the same handling explicit for pets and screens |
| D4 | approve first | a small step past the look that already rides with an ask |
| D9 | approve after D4 has run in the home | the riskiest for trust; its manners need real answer rates |
| D11 | decide with D10 | without it Home forgets an unnamed face within seconds |
| D10 | approve; its consent design is in investigate and identify, section 8 (the owner accepted this recommendation in chat, 2026-12-17; RULES.md not yet edited) | without it Home cannot get to know anyone by voice; a guest must be able to say no and be forgotten |
| D2 | hold until the pose and action bench reports | no evidence yet that a window of frames beats single pictures; the wording should then also cover a posture kept between looks |
| D5, D6 | hold until consent for the cared-for person is designed | a notice someone relies on is a safety promise; D6 names consent but no design says how it is given or withdrawn |
| D7 | turn down | "nothing leaves the home" is the product's promise; Amazon's service may keep and reuse what it is sent unless an organization opts out |
| D8 | turn down for Home | a household that wants recordings already has them in Frigate; Home storing footage adds risk and no new ability |

The designs found two needs no draft covers. Rule A5 has no row for a baby crying or a pet (D5 and D1 would cover them only if their wording names A5). Rule I4 allows learning a person met at home, and nothing yet says how a guest or a child's parent agrees to it.
