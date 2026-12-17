---
title: "Record what the perception benches need"
type: how-to
audience: developer
---
Four checks wait for real recordings or a camera. Record what is listed, then run one command for each. Keep every clip outside the repository.

## Titles (PERCEPT-01)

Record 20 clips of 10 to 30 seconds, each from a different film or show you own, with sound. Include at least five with no title on screen. Put them in one folder with `truth.json`:

```
[{ "file": "01.mp4", "title": "Name of the film" }]
```

Run `bun scripts/bench/perceptionTitle.ts --run /path/to/folder` with `MAIPAI_STACK_KEY` set to a Stack key.

## Poses and actions (PERCEPT-04)

See `docs/dev/pose-bench.md` in the Stack repository for the clip list and its one command.

## Frigate (PERCEPT-06)

1. Set up Frigate with one camera and its Home Assistant integration.
2. Turn recordings and snapshots off for that camera, then restart Frigate.
3. Walk past the camera twice.
4. Run `bun scripts/bench/frigateEvents.ts <camera> <occupancy sensor>` with `FRIGATE_URL`, `HA_URL` and `HA_TOKEN` set.

## Voice and face (PERCEPT-50)

Film 15 minutes of two people talking with a television on. For each thing said, write one line with the voice, the faces whose mouths moved, where the sound came from and whose voice it was:

```
{"voice":"v1","speakingFaces":["f1"],"source":"room","owner":"f1"}
```

Use `"source":"media"` and `"owner":null` for the television. Run `bun scripts/bench/voiceFaceLink.ts sightings.jsonl`. This measures the linking rule; the item also needs a robot that reports moving mouths.

## Robot (PERCEPT-03 and 42)

See `docs/dev/agent/perception-benches.md` in the reachy-mini repository.
