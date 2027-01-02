---
title: "The limiter picks the YouTube exit by itself and never slows a person"
type: decision
audience: developer
status: accepted
date: 2027-01-01
---

The household limiter now chooses which network exit each YouTube request uses, moves off a blocked exit without an admin, and never moves onto the home address by itself. Protection must not slow browsing or playing. Jesse approved this on 2027-01-01.

# The limiter picks the YouTube exit by itself and never slows a person

## Context

[YouTube in Home](youtube-in-home-2027-01-01.md) said the limiter never changes the exit: a blocked exit rested for a day and YouTube stopped until an admin switched by hand. Jesse asked for protection that works without him, then approved this change and added one condition: it must not cost speed. RULES V2 holds the ruling.

## Decision

1. **Exit by job.** A person's own request is browsing, search or playing. It uses the home address unless an admin rule names another exit. A save, a download and a background channel check are background work, even when a person starts one, and use a VPN exit when the household has one. Each job is its own declared purpose in the Stack's network routes, and the limiter picks only among exits the admin's rules allow.
2. **A share per exit.** The household daily caps stay. Each exit also has its own share of them and a health score from its recent results.
3. **Steer before a block.** Among VPN exits, new work goes to the healthiest. Health never moves a person's own request off the home address; only a block or an admin does.
4. **Move after a block.** A blocked exit rests for 24 hours, with no probe. YouTube then uses another healthy VPN exit. When the home address is blocked, YouTube moves to a VPN exit. When a rest ends, each job goes back to the exit its rule names, the home address included: going back after its own rest is not a move.
5. **Guards.** Nothing moves onto the home address by itself, apart from that return. Nothing is sent through a resting exit, so a stream on an exit that starts to rest stops. The request a block stopped is not sent again by itself; the page says what happened and the person may ask again, which uses the new exit.
6. **One exit per video.** The exit that answered a lookup carries that video's stream. The linked account stays on its one exit and waits out a rest.
7. **Speed comes first for a person.** Protecting an exit never delays or queues a person's own request. Background work is paced and gives way when a person asks for something. The limiter can still refuse at a cap or for a resting exit, and the page says which and until when. No gate changes.
8. **Told, not asked.** Home notifies the admins when an exit rests or YouTube moves. An admin screen shows each exit's state, today's count and when a rest ends, and an admin may still set the exit by hand.

## Reuse

Nothing new is stored or shown in a new way. Exits and purposes are the Stack's existing network routes. Shares and health live in the one `service-wall` record. The notice uses Home's notifications, and the exit states use the existing status mechanism on the admin settings page.

## Consequences

- With no VPN exit, a block on the home address still stops YouTube for a day. When every allowed exit rests, that job stops until one wakes.
- A VPN exit is challenged more often and streams slower than the home address, so playing after a home block is slower until the rest ends.
- Tokens and visitor data stay separate per exit, so a move carries no flagged identity.
- Tests use hand-written fixtures. No test sends a request to the service.

## Alternatives we turned down

- **Move to any exit, the home address included.** One bad evening on a VPN exit could get the home address flagged too.
- **Slow every request a little.** It protects the address at the cost of each page and each play, which Jesse ruled out.

## Supersedes

- `SERVICE-WALL-01` in the backlog: its "no exit switching" line.
- [YouTube in Home](youtube-in-home-2027-01-01.md): decision 11, and in decision 10 the home address as the default for every job. The rest stands.
- [The reference tables](youtube-in-home-tables-2027-01-01.md): ruling 5, "nothing switches exit by itself".
