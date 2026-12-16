# Coding on another computer: threat review (2026-12-16)

Threat review that `other-computers-2026-12-16.md` requires before any code. It names the pairing and update threats, the controls each needs,
the four tests to write first, a first slice provable on one Mac, and what waits for a second computer or a real signed release. No code here.

Architect verdict (2026-12-16): APPROVED to build slice 1 below, under the controls listed. Later slices need their own verdict.

## What already exists (reuse, not rebuild)
- **Scoped keys:** `api_keys` (`backend/src/lib/apiKeys.ts`) stores only a hash, has status, expiry, revoke and a `code` scope, and
  `codeAdmission` already refuses a guest, a paused person and a minor without a grant. The helper's key is a row here.
- **Not device tokens:** `lib/deviceTokens.ts` redeems for a full session cookie. A helper holding one could act as the person everywhere,
  so the helper never gets a device token.
- **Signed releases:** `lib/storeIndex.ts` verifies ed25519 envelopes against the catalog's root keys, and `lib/botRelease.ts` already
  checks a release asset that way. The helper uses the same envelope and keys.
- **Folder checks:** `lib/codingImportRoots.ts` walks a path by realpath and refuses a link in any part. The helper uses the same walk.
- **Transport gate:** `lib/codeGate.ts` refuses a public address or a proxy and allows the tailnet only when an admin turned it on.

## Pairing threats and controls
| Threat | Control |
|---|---|
| P1. Someone on the network pairs a helper as another person | Pairing starts on the hub, signed in as the person; the hub shows a one-time code (8 characters, 10 minutes, 5 tries, then void) typed on that computer. The hub never accepts a helper that pairs itself. |
| P2. A child or teen pairs one | The hub refuses unless `codeAdmission` passes and an admin's C3 grant names that person; the grant also names the adult who sets the allow list. |
| P3. The key leaks from that computer | Kept in the OS keystore (macOS Keychain first), never in a file, an allowed folder, a log or the sandbox environment. The key's scope is one new value, `helper`, that can open the helper channel and nothing else: no turn, no settings, no gateway. |
| P4. The key leaks from the hub | Only the hash is stored (CREDENTIALS.md). Each session gets a short per-session `code` key bound to that session (the existing `sessionId` column), which ends with the session. |
| P5. A revoked or expired key keeps working | The hub checks the key on every message, not only at connect, and closes the channel on revoke. The helper ends every session, deletes the key from the keystore and shows "Unpaired" on a 401. |
| P6. A fake hub talks to the helper | The helper dials out to the hub address saved at pairing, over HTTPS pinned to the household CA (`lib/householdCa.ts`). The helper opens no listening port. |
| P7. A stolen or bad hub widens access | The allow list lives only on that computer and changes only in the helper's own window. A hub request that names a folder is checked there by the realpath walk; the hub cannot add, rename or widen a folder. Push and new hosts stay a person's click on that computer. |

Accepted risk: a hub an attacker controls can run the pinned agent inside the allowed folders until someone presses stop or unpairs. It
cannot leave the sandbox, read the home folder or keychain, or push.

## Update path threats and controls
| Threat | Control |
|---|---|
| U1. A forged helper build | The helper verifies the envelope itself against the catalog root keys built into it. The hub only relays bytes and never signs, so a stolen hub cannot ship a helper. |
| U2. An old, weaker build replayed | The version must be higher than the installed one; signed metadata carries an expiry; a lower version is refused even when signed. |
| U3. Update during a session | Refused while any session runs; the update waits until the stop key or unpairing ends the last one. |
| U4. Phone home | The helper downloads only through its hub (docs/PRIVACY.md); no other host. |
| U5. A broken update locks the person out | The previous build stays on disk; a failed self-check on start rolls back, and the stop key works in both. |
| U6. The pinned agent swapped | The agent binary is checked by the same envelope before it starts, every time, not only at install. |

## Runtime controls (SC10 and the note)
- **No sandbox, no session.** Before each session the helper starts the sandbox and runs a probe that tries to read a canary file outside
  the allow list and to reach a host other than the hub. Either one working means refuse, with a sentence that says what to install.
- **Inside the sandbox:** only the allowed folders, read and write; no home folder, keychain, SSH agent, browser profile or the
  person's environment; network to the hub gateway only.
- **Stop key:** a global shortcut and a menu bar item owned by the helper, outside the agent. It kills the agent's process group (or
  stops the container) locally, with no call to the hub, then tells the hub when it can.
- **Indicator:** a menu bar icon and a bordered label while an agent acts, drawn by the helper, never by the agent.
- **No stored frames:** slice 1 has no screen capture at all; the helper asks for no screen recording permission.
- **Logs:** session ids, reason codes and durations only; no key, path, prompt or hostname (rule 6a).

## Tests to write first (each fails today)
1. **Folder outside the list:** a request naming `/tmp/elsewhere`, a `..` path, and a link inside an allowed folder pointing out of it
   are each refused before the sandbox starts, and nothing is written there.
2. **Missing sandbox:** with the sandbox tool removed from `PATH`, and with a fake sandbox that lets the canary read through, the helper
   refuses to start a session and says why.
3. **Revoked key:** revoke the key on the hub while a session runs; within 5 seconds the agent process is gone, the keystore entry is
   deleted, and a new connect gets 401 with no session.
4. **Stop key with the hub unreachable:** block the hub address, press stop; the agent process group is gone within 2 seconds and the
   helper records the stop to send later.
Also first: a bad signature, a lower version and an update during a session are each refused (U1 to U3); a child without a grant cannot
pair (P2); a hub message that adds a folder is ignored (P7).

## First slice, provable on one Mac
Hub and helper both run on the same Mac, the helper as a separate user account so its keystore and home folder are not the hub's.
- Hub side: the `helper` key scope, pairing code routes, per-message key check, revoke closing the channel.
- Helper side (macOS only): pairing, Keychain storage, allow list window, the macOS sandbox with the canary probe, dial-out channel,
  stop key and indicator, the pinned agent in one allowed folder.
- Updates: verify against a test root key, with the real catalog key path stubbed.
- Done when the four tests above and the extras pass on the Studio, with a run log in `data-scratch/runs/`.

## What one machine cannot prove
- **Pairing across real machines:** CA trust on a fresh computer, an address that changes, a laptop that sleeps and wakes.
- **Windows and Linux sandboxes and keystores:** the container path (devcontainers) and DPAPI or libsecret need those machines.
- **A true hub outage:** one Mac can only block the address; a hub powered off or a laptop off the home network needs two machines.
- **Keyboard and pointer win:** synthetic events are not a person's hands; this needs a physical keyboard on a second computer.
- **The real update chain:** a release signed with the catalog's own key and installed by someone who is not a developer needs a signed
  release and a clean computer.
- **Separate user accounts are not separate computers:** shared kernel, shared network stack; slice 1 shows the logic, not the isolation.

## Supersedes
Nothing. This review adds controls to `other-computers-2026-12-16.md` and changes no rule.

## Built: the hub side of slice 1 (2026-12-16)

The owner approved the `helper` key scope. The hub has pairing codes, `/api/code/computers` (pair, list, unpair and the channel
websocket), computers in the Code environments list, and session turns sent over the channel (`backend/src/lib/codingComputers.ts`,
`backend/src/lib/codingComputerAgent.ts`, `backend/src/routes/codingComputers.ts`; tests in `backend/tests/codingComputers.test.ts`).
A session record keeps the spec environment id `cenv-<computer id>`; the app and the API name it `computer:<computer id>`.

Still to build: the helper, adding `helper` to the spec's `api-key` scopes, and the P2 record of which adult sets a minor's allow list.
