---
title: "Draft rules for perception and attention (2026-12-17)"
type: reference
audience: developer
---
All approved drafts are in RULES.md: the owner approved D1, D3, D4, D10 and D11 (I9 to I13) and then D2, D5, D6 and D9 (I14 to I17) on 2026-12-17. D7 was turned down and later approved for TV stills as I18; D8 is turned down.

Design note, never published. Records: [perception](investigate-and-identify-2026-12-16.md), [attention and the body](robot-attend-and-scan-2026-12-15.md) and [companion presence](companion-presence-2026-12-17.md). What each draft unblocks, by deliverable: [perception delivery plan](../plans/perception-delivery-2026-12-17.md).

## Limits every draft keeps

Each is off until an admin turns it on. A minor, a child's device or a guest never turns on a camera or listening for it. Quiet hours and the camera setting still apply, except that safety sounds and an away watch the admin starts run through quiet hours. The robot does not move while held or lying down. Crisis handling, child ratings and gates do not change.

## The drafts

RULES.md holds the wording in force; this table is the record of what was proposed.

| # | Allows | What you risk |
|---|---|---|
| D1 | (in force as I9) A robot or PTZ camera may move on its own to watch people, pets, screens and movement, using positions held in memory | it follows people around a room |
| D2 | (in force as I14) A few seconds of frames may stay in memory, with person and object crops, only to describe an action or a fall | short video of people exists for seconds |
| D3 | (in force as I10) A robot may run detection and tracking itself on its camera, keeping no picture | the camera is being read all the time it is on |
| D4 | (in force as I11) During a task a person asked for, the robot may look again and speak first about a mistake or danger | it interrupts, sometimes wrongly |
| D5 | (in force as I15) Named people may be told of a person seen while away, a baby crying, stillness or night wandering, and a fall or no answer | false alarms, and missed events someone relied on |
| D6 | (in force as I16) A carer who is not an owner may receive those notices, with the cared-for person's consent or their guardian's | someone outside the owners learns about your home |
| D7 | (in force as I18, narrowed to stills of published media on a screen) A crop of a face or logo from published media may be sent to one named service when local matching fails, never from a private screen, a home photo or video, a live person or a child's face | a picture leaves your home, and the service may keep it |
| D8 | (turned down 2026-12-17) A security camera may record to the hub, encrypted, for a set number of days, then delete | footage of your family exists on disk |
| D9 | (in force as I17) In a mode an adult turns on, the robot may speak first outside a task: a danger, something useful or a short social remark about what it sees, never about a body, age, health, mood or dress state | unwanted or awkward comments, and it is plainly watching you |
| D10 | (in force as I12) Home may keep a voice print for a person met at home, link it to their face print when it sees them speak, and take their name from what is said, with no enrollment, and keep any of it only after that person says yes (for a child, the child's own parent or guardian; unsure age counts as a child). Anyone learned this way may say "forget me". Prints are encrypted, and an admin can see and forget them. Never a voice from a television or a call. A child only with a parent's yes. Recognition only names and unlocks nothing. It narrows A2 and A6 | guests and visitors have voice and face data kept without having signed up |
| D11 | (in force as I13) A print of an unnamed face may be held in memory only, for up to 30 days and cleared by a restart, only to say it has been seen before, never who it is (the face twin of A6) | visitors' faces are remembered for weeks without being asked |

No draft allows detecting breathing, naming a stranger, or presenting the robot as a safety or medical device.
