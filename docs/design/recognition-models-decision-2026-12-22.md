---
title: "Recognition uses the models Home already has, adds one open-vocabulary detector, and reads carriers with the vision model"
type: decision
status: proposed
date: 2026-12-22
audience: developer
---
Summary: the recognition service reuses YOLOX, YuNet and SFace, Qwen3-VL and Frigate's plate reader, adds one open-vocabulary detector for packages and delivery vans, and names carriers by asking the local vision model a closed question about a crop. Everything runs at home.

## Context

[The recognition service](recognition-service-2026-12-22.md) must name carriers (Amazon, UPS, FedEx, USPS, DHL), packages, vehicles, plates and known faces from a camera, robot or chat picture, within 2.5 s for a doorbell event. Frigate+ is out, so Frigate's stock models see people and cars but not packages or carrier logos. Two earlier findings bind this choice: no logo detector fit for this use was found (perception design section 9), and DINOv2 picture vectors do not match a logo on a different item (0.56 to 0.76 against a 0.85 bar, measured 2026-12-19).

## Decision

| Job | Model | Runs |
|---|---|---|
| People and vehicles | Stack look, YOLOX nano and small (kept) | Stack |
| Packages and delivery vans | OWLv2 base as the open-vocabulary detector, queried with fixed words ("cardboard box", "delivery van", "mail truck"); Grounding DINO tiny is benched against it and the better one is kept | Stack, once per event on the best snapshot |
| Carriers and uniforms | Qwen3-VL 4B (the Stack vision role) asked one closed question per crop: which of amazon, ups, fedex, usps, dhl, other, unsure; `logoMark` shape words for brands an admin teaches | Stack |
| Plates on Frigate cameras | Frigate 0.18 license plate recognition, taken from the event | Frigate's host |
| Plates elsewhere | the Stack text reader PERCEPT-05 keeps, on a vehicle crop | Stack |
| Faces | YuNet and SFace (kept) | Home |
| Scene fallback | Qwen3-VL 4B; 8B when a person asked and the machine is idle | Stack |

Placement is the Stack's job. The default is the always-on Mac (Apple silicon, CoreML and ONNX); the household's NVIDIA GPU takes the open-vocabulary detector and the vision model through the Stack's existing offload setting when an admin turns it on. Home holds no model-specific code (the Stack's packs do).

## Consequences

- No new model is trained. Adding a carrier is a word in a list or an admin teaching a logo.
- The vision model answers a closed question, which small models do far better than an open one; "unsure" is a valid answer and is never shown as a carrier.
- Frigate's plate reading is used as is, so plates need no new detector. Plates from a robot or chat are rare and read slowly.
- Two benches gate the build: the detector pair on 40 public doorstep photos, and the carrier question at 90% precision.

## Alternatives we turned down

- YOLO-World and YOLOE: they run only inside the Ultralytics runtime, turned down earlier for YOLO11 pose (perception design section 11).
- A trained logo classifier: no usable public logo set (perception design section 14), and five carriers do not need one.
- DINOv2 logo fingerprints: measured to miss the same mark on a different item.
- Frigate+ models: a paid subscription, ruled out by the owner.
- Frigate's own face recognition and generative descriptions: a second face store and a second narrator (platform principle 1).

## Where to read more

- [Recognition service](recognition-service-2026-12-22.md)
- [Investigate and identify, sections 5 and 9](investigate-and-identify-2026-12-16.md)
