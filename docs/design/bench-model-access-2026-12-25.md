---
title: "Benches reach the model with a bench-scoped app key, never the live Stack token"
type: decision
audience: developer
status: proposed
date: 2026-12-25
---
Summary: today thirteen bench scripts and three shell scripts read the live Stack's `home-view-token` file. That is the live hub's own key and sessions must not use it. The owner issues one named, revocable bench app key; benches read it from one environment variable and refuse to start without it.

## Context

On 2026-12-25 the robot-path reply bench was found to authenticate with `/usr/local/maipai-home/stack/data/keys/home-view-token`, through `chat-ab-01.ts` (line 274, since b6e7947f3 on 2026-12-06). The same default path is in the scripts listed below. The bench stopped after its current cell. Every number measured before then stands, but the access route was not allowed.

## Decision

1. The owner issues one app key for benches, named `bench`, scoped to the chat, embeddings and speech routes, revocable at any time. A session never creates it.
2. A bench reads it from `MAIPAI_BENCH_STACK_KEY` and sends it the way an app key is sent. Every call shows in `stack.log` as `app_key.use` with the key's name, so a bench's traffic is visible and separate from the hub's.
3. One shared helper (`backend/scripts/bench/stackAuth.ts`) is the only reader. It throws "Set MAIPAI_BENCH_STACK_KEY to the bench key the owner issued; the live Stack token is never used by a bench." when the variable is empty. It has no fallback to a token file. A test fails if any file under `backend/scripts/bench/` or `scripts/` names `home-view-token`.
4. A bench that needs no model (scorers, prompt-walk tests, the duplex-entry tests with a scripted engine) keeps running with no key.

## Consequences

- Benches that reach the model stop working until the owner sets the variable. That is intended.
- Home's own runtime keeps its view token; nothing here changes the live hub.
- The files to change are: `account-actions-01`, `chat-ab-01`, `chatgptGapHome`, `chatgptGapLocalJudge`, `chatgptGapRun`, `commitment-judge-01`, `holding-line-tts`, `morning-note-01`, `readiness-bench-01`, `researchLive`, `tools-recall-01`, `two-doc-compare-01`, `unattended-run-01` (all in `backend/scripts/bench/`), and `scripts/install-parity.sh`, `scripts/pipeline.sh`, `scripts/verify.sh`. The three shell scripts need a separate read: they may run on the hub itself, where the view token is the right one.

## Alternatives we turned down

- A dev hub with its own engine: it needs a second copy of the large model in memory next to the live one.
- A per-session key made by a session: sessions never mint credentials.
