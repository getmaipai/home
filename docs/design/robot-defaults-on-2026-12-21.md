# Robot abilities on by default (2026-12-21)

Jesse asked for the robot's person-like abilities to work without being switched on first, because an ability that was built and left off is not used. Rule D1 in [RULES.md](RULES.md) says which abilities, and what stays unchanged.

## Decision

The listed abilities default to on for an adult's or shared robot, with the software and models each one needs installed with the robot kit. A robot assigned to a minor or a guest keeps camera and microphone abilities off. A stored off choice survives updates.

## What it costs

A robot at these defaults listens to room sound continually, may hear people talking over a television, and guesses age, gender, race and expression when a person asks.

## Supersedes

The "off until an admin turns it on" default, for the listed abilities on robots only, in R1, A2, A5, A7, I1 (following a reaction), I9, I10 and I17. The "off by default" line of `docs/design/scene-awareness-2026-11-13.md` for robots only.
