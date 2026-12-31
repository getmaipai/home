NF1 | `person_beside_source_replies_while_source_alone_never_does` | before PASS, after PASS (existing v1 gate behavior) | Home fixture and replay test only | `a292b9be70`
Proof: `near-far-v0: PASS tv_only_replies=0 person_beside_tv_replies>=3`.
NF3 | `person_beside_source_keeps_both_facts` | before FAIL: live face blocked by stored source; after PASS | `robotSourceEvidence.ts`, `robotAddressedGate.ts`, `robotAddressedMixed.test.ts` | `24d464f96d`
Proof: `near-far-fusion: PASS person_cue_wins=1 source_only_replies=0`.
NF6 | `media_voice_does_not_override_live_face` | before FAIL: media history/source cue blocked live face; after PASS | `voiceHeardBefore.test.ts` (production fix in NF3) | `e15d4ca19f`
Proof: `near-far-history: PASS media_history_is_cue=1 live_person_kept=1`.
Checks: all three requested test files pass; `bunx tsc --noEmit` had no diagnostics.
`check.sh --pre` started but stopped in dependency setup after reporting stale backend dependencies; no final preflight verdict was returned.
Open: the host replay harness and fixtures live in sibling `reachy-mini` and were not changed; NF1's Home test uses synthetic evidence objects and does not extend that host replay.
