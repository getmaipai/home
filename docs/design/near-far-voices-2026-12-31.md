---
title: "Near and far voices over playing speech sources"
type: reference
audience: developer
status: proposed
date: 2026-12-31
---
# Near and far voices over playing speech sources

Home should trust a person in the room only when independent live-person evidence agrees; a bearing alone cannot separate a person from a speech source. Reachy can offer useful DSP today, but clean separation and its distance limit remain unmeasured.

Design note, proposed. Scope: Home `docs/design/`; no code changes. “Speech source” means playback from a TV, radio, phone or tablet. A person speaking on a call counts as a guest only when a person in the room cues Home. Overheard speech never earns a reply. Replies still require a wake word, soft wake word or always-respond mode.

## What exists today

| Piece | State | Evidence |
|---|---|---|
| `backend/src/lib/peopleGate.ts`: strict `source_evidence` v1 parser and optional fail-closed person gate | Built; tests in `backend/tests/peopleGate.test.ts` and `peopleGateReplay.test.ts`; fixture proof only | Code, Home tests |
| `backend/src/lib/robotSourceEvidence.ts`: aggregates face-at-bearing and empty-look evidence; retains suspected empty directions | Built; unit tested; no room measurement | Code, `backend/tests/robotAddressedMixed.test.ts` |
| `backend/src/lib/voiceHeardBefore.ts`: short-lived in-memory embedding history labels new, heard-before, media or person | Built; unit tested; cosine threshold and field behavior unmeasured on Reachy audio | Code; `docs/design/hear-over-media-2026-12-15.md` |
| `backend/src/lib/robotAddressedGate.ts`, `backend/src/lib/turnGate.ts`: source and addressed-turn gates | Built; tests and fixture replay; no acoustic proof | Code and tests |
| `backend/src/routes/voiceDuplex.ts`: duplex direction messages and voice path | Built; route-tested; direction currently one angle, not raw channels | Code |
| Reachy `agent/home_client.py`: captures two channels at 16 kHz, streams processed mic audio, polls `/api/state/doa`, sends face/bearing evidence | Built in the inspected robot worktree; integration tests exist; no person-plus-TV measurement | Robot code and `host/tests/test_people_source_evidence.py` |
| Reachy chip and daemon raw-channel path | Six-channel firmware can expose raw mic 0 to 3, but is not what the current daemon captures | Read in Seeed firmware docs; not measured on this robot |
| Commons bot-neutral evidence sender | `speaker_evidence_feed` exists in `bot-host/src/maipai_bot_host/capabilities.py` `KNOWN`, with source evidence v1 and bearing/face seams | Built in commons source; `source_feed.py` and capability tests exist |
| Home app-side speech extraction for a target person | Not built | No local implementation found; WebSep offers a toolkit, not a verified ready-to-run checkpoint |

## What the hardware gives

**Read** means documented in source or code. **Measured** means measured on this Reachy hardware. **Unknown** means the source does not establish the claim or no robot run was available. None of the acoustic separation values below is measured on the robot.

| Fact | Status and exact meaning | Source |
|---|---|---|
| Array | **Read:** four PDM microphones in a line on the Reachy Mini XVF3800 array. Linear geometry is front/back ambiguous. **Unknown:** microphone spacing and production unit variation. | [Pollen Reachy Mini hardware spec](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/platforms/reachy_mini/hardware.md); [XMOS geometry guide](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_user_guide_v3.2.1.pdf) |
| Daemon direction | **Read:** daemon `/api/state/doa` exposes `angle` and `speech_detected`; bot code turns this into one room bearing. Current polling is about 5 Hz in the Home client. **Unknown:** bearing error, update cadence under load and exact front/back behavior on each unit. | Reachy repo `agent/home_client.py`; [Pollen media controls](https://huggingface.co/buckets/hf-doc-build/doc/tree/reachy_mini/v1.7.0/en/platforms/reachy_mini/media_advanced_controls.md) |
| Beam angles and energy | **Read:** XVF3800 has one free-running beam and two focused beams; its control interface can report four azimuths: focused 1, focused 2, free-running, auto-selected. The programming interface also exposes speech-energy information for beam choice. **Unknown:** whether Reachy’s current daemon exposes these readings. The inspected daemon exports only the selected `angle` and speech flag. | [XMOS datasheet](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_datasheet_v3.2.1.pdf); [XMOS programming guide](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_programming_guide_v3.2.1.pdf); Reachy code above |
| Echo cancellation | **Read:** chip AEC uses the robot speaker’s far-end reference to cancel robot playback. **It does not cancel a separate TV or phone**, because the robot has no reference signal for that source. | [XMOS datasheet](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_datasheet_v3.2.1.pdf); [Pollen audio controls](https://huggingface.co/buckets/hf-doc-build/doc/tree/reachy_mini/v1.7.0/en/platforms/reachy_mini/media_advanced_controls.md) |
| Beam and gain | **Read:** chip firmware supports an auto-selected beam, two tracked/fixed focused beams, automatic gain control and echo/noise processing. **Unknown:** whether present firmware allows Home or daemon code to set a focused beam or null at runtime, and which beam the active Reachy image selects. | [XMOS datasheet](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_datasheet_v3.2.1.pdf); [Seeed host controls](https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/blob/master/python_control/readme.md) |
| Raw channels | **Read:** six-channel USB firmware maps processed outputs to channels 1 and 2 and raw microphones to channels 3 through 6. Raw channels need host-side gain for listening. **Unknown:** firmware update compatibility and capture performance on the assembled robot. | [Seeed six-channel firmware](https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/blob/master/xmos_firmwares/usb/readme.md); [channel routing](https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/blob/master/python_control/readme.md) |
| Measured range | **Unknown:** no valid person-plus-speech-source test on this robot establishes a distance, level difference, angle gap or word-error-rate bound. | Measurement plan below |

### Measured on the robot, 2026-12-31

Read-only probes of one Reachy Mini Wireless on its stock image settle four of the unknowns above. Nothing was installed or changed.

| Fact | Measured |
|---|---|
| Raw channels | The sound card captures six channels at 16 kHz, 16 bit, and the running capture uses all six. No firmware flash is needed for raw microphones. Which channel carries which microphone is still to be confirmed by a tap test. |
| Beam angles | The daemon route `GET /api/audio/config/parameter/AEC_AZIMUTH_VALUES` returns four angles in radians and they move between reads. |
| Beam speech energy | `AEC_SPENERGY_VALUES` returns four numbers; all were 0.0 in a room with no speech. Values during speech are not measured yet. |
| Fixed beams | `AEC_FIXEDBEAMSAZIMUTH_VALUES` (two angles), `AEC_FIXEDBEAMSONOFF` and `AEC_FIXEDBEAMSGATING` are readable and marked writable in the robot SDK's parameter table; they read 0 (off). Writing them is not tested. |
| Output routing | `AUDIO_MGR_OP_ALL` is readable and writable, so the two processed output channels can be pointed at different beams. Not tested. |

So slice NF4 needs no flash, and the chip beam toward the person (two focused beams the host can aim) moves from "unknown control" to "measure first": aim one fixed beam at the person's face bearing and compare word recall with the auto-selected beam.

## Cues

Costs are qualitative until the chosen implementation runs on the CM4. “Low” means scalar bookkeeping over current samples; “unknown” means no implementation benchmark. A cue can support a gate without making a reply eligible.

| Cue | Separates | Needs | CM4 cost | Accuracy evidence and limitation |
|---|---|---|---|---|
| Level and change with head turn | Near/far, sometimes live/playback | Current processed level plus head yaw; raw channels improve it | Low | **Unknown** for Reachy. AGC changes absolute level. Near/far confounded by source volume and orientation. If person and TV are in line, the turn changes both together. |
| Direct-to-reverberant ratio | Near/far | Raw channels preferred; estimate speech and late energy | Unknown | No Reachy benchmark found. Literature treats reverberation as a far-field degradation cue, not a reliable live/replay detector. Same-line sources share room response. |
| Inter-microphone coherence | Near/far and live/playback only weakly | Six-channel raw firmware, calibrated geometry | Unknown | **Unknown** on this array. Replay detection research uses spatial features, but array mismatch harms generalization. Same-line sources can have similar coherence. [Mismatch study](https://arxiv.org/abs/2503.07357) |
| Bearing stability | Neither alone; moving bearing can support live source | Chip angle over time and head yaw | Low | Current code has bearing history but no accuracy result. A fixed person and fixed TV can both be stable. If in line, their bearing is identical within array resolution. |
| Stored screen bearing | Live vs playback when the source maps to that screen | Home’s remembered screen/source bearing; one cue only | Low | Existing `robot.tv.ignored_directions` is direction-based and can misclassify a handheld device. Same-line person cannot be separated by bearing. A live person cue overrides media trust for that utterance. |
| Lip movement at bearing | Live vs playback | Camera, face box, mouth motion and synchronized speech | Medium/unknown | Reachy face evidence exists; synchronized lip-motion accuracy is unmeasured. A person standing in line with the TV can still be distinguished by a visible mouth only if camera resolution and occlusion permit. |
| Band limits and compression traces | Live vs loudspeaker | Raw audio; local replay detector or spectral features | Unknown | Replay studies show channel and array mismatch are material; no transferable Reachy accuracy. Modern loudspeakers and calls can be full-band. Same-line geometry does not remove spectral traces, but TV audio may be indistinguishable after room and AGC effects. [ReMASC 2026 data](https://zenodo.org/records/22042926) |
| Voice match to a known person | Live vs playback if paired with trusted face/source history; voice alone neither | Hub embedding model and in-memory voice history | Medium, unmeasured here | Existing TitaNet history uses cosine 0.55, unmeasured for this robot. A recording of a known person matches too. Do not enroll or trust playback; a room-person cue establishes a guest for a call. |
| Many voices or music under speech | Live vs playback weakly | Hub sound or transcript model; optionally speaker segmentation | High/unknown | Existing synthetic bench shows mixed transcription degrades as person level falls; no real-room accuracy. Live conversations also have many voices and a person can speak over music. Same-line cue does not help. |

**Same-line failure:** direction, bearing stability, a chip beam and a null cannot tell two co-linear sources apart. Level and coherence may still differ with distance, but the chip’s AGC and room reflections can erase or reverse those differences. Lip movement or learned speech-source history can classify origin; neither guarantees cleaner audio. When cues disagree, keep the ordinary wake/addressee gate and do not answer source-only speech.

## Separation options

| Method | Expected gain or WER | Where | Latency | License | Verdict |
|---|---|---|---|---|---|
| Chip beam toward person | **Unknown** on Reachy. XMOS documents beams, not a Reachy person-over-TV gain. | XVF3800 | Chip path delay not measured here | XMOS firmware/tool terms; verify exact image | Measure first. The current daemon does not expose steering control. |
| Steer a beam from raw channels (prebuilt first: [ODAS](https://github.com/introlab/odas), [pyroomacoustics](https://github.com/LCAV/pyroomacoustics); no hand-built beamformer before both are tried) | **Unknown**. Prior Home synthetic 0.2 to 0.4 dB plain steering used an assumed 3 cm circle, not this linear array. | Hub or CM4; prefer hub | Unknown; compute and buffering must be measured | New implementation license depends on chosen DSP code | Later. Six-channel firmware and geometry calibration first. |
| Null toward stored speech-source bearing | Prior synthetic best case 6.1 to 11.3 dB at 60/150 degrees, no echo, circular 3 cm array; **not Reachy evidence**. Same-line target and null coincide, so expected gain is unknown and can be zero. | Chip if firmware accepts null, otherwise raw-channel hub DSP | Unknown | Firmware/interface terms; own DSP license to choose | Measure first. Only candidate with a plausible low-cost first signal path. |
| Target speaker extraction on hub from a voiceprint | No verified checkpoint or Reachy WER. A voiceprint can identify a replay as familiar, not make it live. | Home hub / Stack role | Unknown; needs segment buffering | WeSep toolkit Apache-2.0, but ready pretrained packages are under validation; checkpoint license unknown | Later, after local checkpoint, consent-policy, latency and WER review. |
| Local source separation models | No compatible model’s Reachy WER verified. 2026 regional extraction paper reports +5.1 dB SI-SDRi over geometry-aware baselines on its own four-mic benchmark, not this array. | Hub only for first version | Unknown; benchmark needed | Paper does not establish deployable weights/license | Later. Do not claim that SI-SDRi as person-over-TV gain. |

The older Home bench’s 6 to 11 dB null result is a synthetic upper-bound clue only. It used a circular geometry, exact bearing, no echo and one clip. This note does not promise any distance at which speech stays clean while a speech source plays.

## Design and ownership

Build spec first. Keep one `source_evidence` record per utterance, transient, with no audio, transcript, name or embedding. Extend v1 to v2 only when both old and new fixtures validate.

| Field | Range or shape | Computed by |
|---|---|---|
| `v`, `t_ns`, `speech` | `2`; nonnegative monotonic nanoseconds; boolean | Bot-neutral commons sender; robot seam supplies clock and speech activity |
| `voice_bearing_deg`, `bearing_spread_deg` | -180..180 or null; 0..180 or null | `bot-host` from body seam samples and head yaw; robot seam reads daemon angle |
| `align_ms`, `head_yaw_deg`, `looked` | 0..60000; -180..180 or null; boolean | `bot-host` aligns sample time and pose; camera seam supplies whether it looked |
| `faces[]` | max 16; bearing -180..180, width 1..10000 px, age 0..600000 ms, lip activity 0..1 or null | `bot-host` computes bearings and lip motion from camera facts; robot supplies detections/frames through existing sensor seam |
| `near_level_dbfs`, `far_level_dbfs`, `level_delta_db` | -120..0 or null; -120..0 or null; -120..120 or null | Robot seam reports per-channel levels only with raw-channel capability; `bot-host` derives near/far comparison after calibration |
| `direct_reverb_ratio_db`, `mic_coherence` | -120..120 or null; 0..1 or null | `bot-host` from raw channels; null unless capability and calibration are present |
| `speech_source_bearing_deg`, `speech_source_match` | -180..180 or null; 0..1 or null | Home companion supplies a transient stored source bearing/match; `bot-host` only transports it |
| `replay_score`, `voice_match_score`, `overlap_score` | 0..1 or null | Home/Stack local models; never robot identity logic |
| `source_votes` | enum set: `person_live`, `speech_source`, `mixed`, `unknown` | Home companion combines evidence and model output |

Scores are evidence, not verdicts. The Home companion decides source class and whether the utterance can enter a turn. A live person at a speech-source bearing is a person cue, not a reason to suppress them. A person in the room who identifies a call makes that remote voice a guest until silence or goodbye; the guest keeps every unknown-speaker gate and is never learned (rule I12). Speech-source-only audio never answers. No cue bypasses wake/addressee mode.

| Layer | Owns exactly this work |
|---|---|
| commons `spec` and `bot-host` | First: versioned bot-neutral `source_evidence` schema, fixtures, validation, sender and aggregation behind `speaker_evidence_feed` in `bot-host/src/maipai_bot_host/capabilities.py` `KNOWN`. Add a separate capability for raw microphone arrays only after a second bot can declare it honestly. |
| Robot repo | Only sensor seam: read daemon angle, speech flag and pose; when six-channel firmware is supported, capture and timestamp raw channels and levels. No source decisions, identity, model, memory or thresholds. |
| Home companion | Source records, learning/forgetting, local model calls, cue fusion, policy, and final answer decision. Use existing per-device remembered speech-source bearing as one cue, never as a sole authority. |

## Fit for StackChan

StackChan has an ESP32-S3, one or two microphones and a small speaker beside them; the hub must do heavier work. Values are feasibility judgments, not tests. “Capability stays undeclared” means no shared UI or policy assumes the signal exists.

| Field or cue | StackChan fit | Evidence |
|---|---|---|
| Speech flag and one bearing | Works degraded; can declare only if its mic stack really supplies a stable bearing | Existing `speaker_evidence_feed` allows missing bearing; no array bearing in the stated StackChan hardware |
| Face bearing, lip movement, looked | Works degraded when a camera exists; otherwise not possible and camera-dependent fields stay null | StackChan’s small speaker/mic spec does not guarantee a camera |
| Near/far level | Works degraded with calibrated mic gain and hub history | One/two microphones can report level, but speaker placement and AGC need per-unit calibration |
| Direct/reverb, coherence, raw channel energy | One mic: not possible. Two mics: works degraded only with synchronized raw channels and known spacing. Keep raw-array capability undeclared until verified | No raw multichannel interface established in current StackChan declaration |
| Speech-source bearing and source memory | Works degraded as Home knowledge; direction match absent when bearing absent | Home can remember a source class without asserting acoustic direction |
| Replay, voice match, overlap scores | Works on hub if local model and input audio are available; latency/quality degraded by tiny mic and speaker proximity | StackChan hardware description; models run in Home/Stack, not ESP32-S3 |
| Beam and null output | Not possible from one mic; two-mic adaptive output is unproven. Capability stays undeclared | No measured StackChan array or beam API |

## Slices and proofs

First slice is useful alone: it makes existing behavior measurable with recorded fixtures and clarifies the exact source decision before changing hardware. All proof lines are targets, not results. No fixture may include private household audio; use licensed or generated public fixtures and synthetic geometry.

| ID | Layer and repo | Files | Failing test today | Proof line | What fails it / measurement |
|---|---|---|---|---|---|
| NF1 | Home companion, Home | `backend/src/lib/robotSourceEvidence.ts`, `backend/tests/peopleGateReplay.test.ts`, replay fixtures | Existing proof `people-gate-v0: PASS tv_only_replies=0 one_person_replies>=5` lacks a person-beside-source scene | `near-far-v0: PASS tv_only_replies=0 person_beside_tv_replies>=3` | Any speech-source-only reply or missed awake person; recorded fixtures, no robot required |
| NF2 | commons `spec` then `bot-host`, commons | New `spec/schemas/source-evidence.schema.json`, fixtures, `bot-host/src/maipai_bot_host/presence/source_feed.py` | Proposed `test_source_evidence_v2_ranges` in new `spec/tests/py/test_source_evidence.py`; no existing source-evidence schema test found | `near-far-v1: PASS valid_v2=1 invalid_ranges=all_rejected old_v1_readable=1` | Unknown field/range accepted, old turns break; fixtures only |
| NF3 | Home companion, Home | `backend/src/lib/robotSourceEvidence.ts`, `backend/src/lib/robotAddressedGate.ts`, `backend/tests/robotAddressedMixed.test.ts` | Existing `robotAddressedMixed.test.ts` has mixed-source coverage, but not explicit stored-source-bearings plus same-line person scene; add `person_beside_source_keeps_both_facts` | `near-far-fusion: PASS person_cue_wins=1 source_only_replies=0` | Stored source bearing erases a live face-at-voice or wakes on source-only speech; fixtures only |
| NF4 | Robot sensor seam, Reachy repo | `agent/home_client.py`, `agent/wake_bearing.py`, `host/maipai_body/measure/wake_doa.py`, `host/tests/test_people_source_evidence.py` | Proposed `test_raw_channel_levels_and_selected_beam_are_reported`; current `test_evidence_carries_no_identity_fields` verifies the v1 fixture shape only | `near-far-telemetry: PASS doa_hz>=5 raw_channels=4 beam_values=4` | Missing/stale fields, clipping or speech flag mismatch; robot measurement with person present, about 12 minutes |
| NF5 | commons `bot-host`, commons | `bot-host/src/maipai_bot_host/presence/source_feed.py`, capability and tests | `test_second_bot_without_array_omits_raw_fields` (new; currently absent) | `near-far-stackchan: PASS raw_capability=undeclared null_fields_preserved=1` | StackChan identity claims unavailable sensor values; recorded capability fixtures, no robot required |
| NF6 | Home companion, Home | `backend/src/lib/voiceHeardBefore.ts`, `backend/src/lib/robotAddressedGate.ts`, history tests | Proposed `media_voice_does_not_override_live_face` (add to existing voice-history tests; verify exact test file during implementation) | `near-far-history: PASS media_history_is_cue=1 live_person_kept=1` | Familiar replay treated as live or a person cue overwritten; recorded fixtures |
| NF7 | Robot seam plus Home companion, Reachy and Home | chip control adapter (new), `backend/src/lib/robotAddressedGate.ts`, robot measure harness | `test_null_suppresses_source_without_harming_person` (new; currently absent) | `near-far-null: PASS person_words_recall>=90 source_words_recall<=10` | Any source angle/distance misses target; on-robot person required, about 20 minutes; thresholds are proposed test criteria, not known performance |
| NF8 | Home companion, Home/Stack | Stack model manifest, stream adapter and Home fusion tests | `test_local_extractor_reduces_person_wer` (new; currently absent) | `near-far-extract: PASS person_wer_delta<=-10pp p95_latency<=1500ms` | License, memory, latency or WER threshold miss; recorded fixture suite first, then 20-minute robot confirmation |

## Measurement plan

NF4 and NF7 need a person in the room. NF8 needs the same person only after the recorded fixture gate passes. Keep recordings in ignored `data-scratch/`, label them by persona, and delete them after measurements. Store derived metrics, not audio, in the result note.

| Run | Setup and record | Decision numbers |
|---|---|---|
| Telemetry, 12 min | Quiet room; person at 0.5, 1, 2 and 3 m; speech source at same distances and at 30, 60, 90 and 180 degree separations; capture daemon angle, speech flag, four beam angles/energies if exposed, head pose, processed stereo and six-channel raw capture if supported. Repeat with head still and 20-degree turns. | Record actual sample rate, missing/stale percentage, bearing median absolute error, 95th-percentile error, speech-flag recall, clipping fraction and per-channel level. Steering is eligible only if control is reachable and bearing 95th percentile is below half the planned null width. Unknown thresholds must be chosen from these results. |
| Same-line distance/level, 10 min | Person and speech source at one bearing, person at 0.5/1/2/3 m; source at 1/2/3 m. Sweep source playback level in measured dBA at robot position: 45, 55, 65 and 75 dBA, and person speech at conversational level. Record ground-truth separate source tracks and mixed capture, then utterance transcript references. | Report person/source input SNR, direct/reverb proxy, source/person word recall and WER, level-delta distributions, and null/extraction gain with 95% bootstrap intervals. A method passes only if person WER improves at least 10 percentage points without lowering person word recall below 90%; those are proposed acceptance criteria, not expected results. |
| Cross-bearing/null, 20 min | Repeat at 30, 60, 90 and 150 degrees, three distances and two source levels; use exact surveyed bearings and keep the person speaking wake-addressed phrases. | “Build now” only if median person-over-source improvement is at least 6 dB and 10th percentile at least 3 dB in the tested geometry, with at least 90% person-word recall. Same-line condition is reported separately and cannot be inferred from this pass. |
| Recorded local-model bench | Freeze same-line and cross-bearing fixture set; run local candidate on intended hub and record model hash, license, peak RAM, real-time factor, p50/p95 latency, WER and word recall. | Extraction proceeds only with a redistributable model license, p95 added latency <=1.5 s, at least 10 percentage-point lower person WER, and no safety-gate regression. Otherwise leave model unshipped. |

## Open owner questions

| Question | Recommended default |
|---|---|
| Should a first release require a visible face to promote an utterance from a speech-source bearing to a live person? | Yes. A face-at-voice or explicit room-person call cue is the only promotion; voice identity alone cannot prove live presence. |
| May six-channel firmware be installed for the measurement slice? | Answered by measurement on 2026-12-31: not needed, the stock image already captures six channels. |
| What source-volume range defines “TV plays” for acceptance? | Use the plan’s 45 to 75 dBA sweep and report all levels, with no single universal range claim. |
| Should target-speaker extraction be in the first shipped package? | No. Require a local, redistributable checkpoint and measured same-line benefit first. |

Backlog row ROBOT-RECORDING-FILTER-01 has the same goal and is paused by the owner. This note does not restart it; slices NF7 and NF8 wait for the owner's word on that row.

## Supersedes

Nothing. It extends [hearing over media](hear-over-media-2026-12-15.md) with the near and far cues, the version 2 evidence record and the measurement plan.

## Sources

- [XMOS XVF3800 datasheet](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_datasheet_v3.2.1.pdf)
- [XMOS XVF3800 programming guide](https://www.xmos.com/documentation/XM-014888-PC/pdf/xvf3800_programming_guide_v3.2.1.pdf)
- [Pollen Robotics Reachy Mini hardware specification](https://github.com/pollen-robotics/reachy_mini/blob/main/docs/source/platforms/reachy_mini/hardware.md)
- [Pollen Reachy Mini audio controls](https://huggingface.co/buckets/hf-doc-build/doc/tree/reachy_mini/v1.7.0/en/platforms/reachy_mini/media_advanced_controls.md)
- [Seeed six-channel XVF3800 firmware](https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/blob/master/xmos_firmwares/usb/readme.md)
- [Seeed XVF3800 channel routing](https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/blob/master/python_control/readme.md)
- [Multi-Channel Replay Speech Detection Synthetic Dataset (2026)](https://zenodo.org/records/22042926)
- [Impact of Microphone Array Mismatches to Learning-based Replay Speech Detection (2025)](https://arxiv.org/abs/2503.07357)
- [Microphone Geometry Aware Regional Target Speaker Extraction (2026)](https://arxiv.org/abs/2611.00894)
- [WeSep target speaker extraction toolkit](https://github.com/wenet-e2e/wesep)
- [WeSep 2024 paper](https://arxiv.org/abs/2409.15799)
- [Home hearing over media design note](hear-over-media-2026-12-15.md)
- [Home perception and identification rules](RULES.md#perception-and-identification)
