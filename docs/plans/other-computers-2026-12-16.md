# Coding on another computer: safety note (2026-12-16)

Design and safety note for owner decision 3 (a session runs in the hub sandbox or on another computer) with SC10. No code. The sandbox ships first and stays the default.

## What runs, where
A small helper the person installs on that computer, paired to the hub with a device key that can only take coding requests. It runs the same pinned agent inside an operating-system sandbox or a container on that computer. Without one of the two, the helper refuses to start a session. The model stays on the household's Stack.

## Files and keys
Only folders the person picked on that computer, named in an allow list per app and folder; the hub cannot add one. No home directory, keychain, SSH agent, browser profile or environment secrets enter the sandbox. Network is the hub gateway only; push and new hosts stay a person's click.

## The five additions (SC10)
- A visible indicator on that computer while an agent acts.
- A stop key that works outside the app and ends the agent's process.
- The person's keyboard and pointer always win.
- An allow list per app and folder.
- No stored frames or screen recordings.

## Who
Adults, per computer, chosen by the person at that computer. No child or teen session. Unpairing ends every session and removes the key.

## Before any code
A threat review of the helper's update path and pairing, and tests first for: a folder outside the list, a missing sandbox, a revoked key, and the stop key with the hub unreachable.
