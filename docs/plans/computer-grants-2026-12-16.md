# Coding agents on other computers: who may reach what (2026-12-16)

An admin grants a person one computer at one level: look only, chosen folders or whole machine. Each command asks by default.
Look only and folders are enforced by the operating system sandbox; whole machine has no sandbox and the screen says so.

**Status (owner, 2026-12-16): whole machine is held off.** The hub, the helper and the Computers page offer look only and folders until the phone approval in [computer self-approval](computer-self-approval-2026-12-16.md) is built (`backend/src/lib/wholeMachine.ts`).

PC-GRANTS-01. Builds on [coding on another computer](other-computers-2026-12-16.md) and its [threat review](other-computers-threat-review-2026-12-16.md).

## The model
- **A computer is a computer.** The hub's own machine is reachable only if an admin installs the helper there. No special path.
- **Two keys must turn.** The installing admin sets, on the computer, a *ceiling* (highest level) and an *offer list* (folders that may
  be granted). On the hub, an admin grants a person a level and folders within those. The helper enforces the smaller.
- **Default none.** Adults, teens and children start with no grant. Pairing a computer becomes an admin act, not a person's.
- **Minors.** A grant to a child or teen passes `codeAdmission` and `adultWhoAllowed` first, as today (C3, C7). Nothing here widens that.
- **Approval.** `ask_each` (default): every command and file change is a card. `no_ask` is a separate admin choice per grant.
- **Hub data.** On the hub's computer, its install and data folders are refused unless the grant carries `hub_data`, a separate admin choice.

## How each level is enforced
| Level | macOS | Linux |
|---|---|---|
| Look only | `sandbox-exec` profile (`helper/src/sandbox.ts`): read granted folders and system programs; writes only to session scratch; network only the helper's loopback door | bubblewrap: granted folders `--ro-bind`, system read-only, scratch home, `--unshare-all`, the door through a bound socket, `--die-with-parent` |
| Folders | Today's profile: read and write the granted folders; git hooks, git config and the agent's own config files denied | bubblewrap with `--bind` for the granted folders, the rest as look only |
| Whole machine | No sandbox. The agent runs as the installing account, with all its rights and the network | The same |

Before every sandboxed session the probe runs (canary outside, another port); look only adds a write in the granted folder, which must fail.
Any leak means no session. Linux needs unprivileged user namespaces (Ubuntu 24.04 limits them, so the package ships an AppArmor profile);
with no bubblewrap the helper refuses and names what to install.

**Not OS-enforced.** The per-command card is the pinned agent's own permission check, not the kernel's. Sandboxed, the sandbox still bounds
a command that slips past it. In whole machine nothing does: an approved command can do anything the account can, stopping the helper too.
The screen says:
"Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own."

## Per-command cards
The helper runs OpenCode in server mode inside the sandbox, reachable only from the helper. Each permission ask becomes an `ask` frame; the
hub writes the audit row and shows the card (computer, level, folder, whole command). The helper replies `once` or `reject`, never `always`;
10 minutes of silence rejects. A computer session starts with outside content, so a command asks even with `no_ask`; only reads and file
changes in Auto edit run without a card. Its inline config sets every permission to ask; a folder holding `opencode.json` or `.opencode/` is refused,
and the sandbox denies writing them. The hub sandbox keeps today's run mode and brake. Proved against OpenCode 1.19.3 in the sandbox
(`helper/tests/helper.test.ts`, "the pinned agent, for real").

## Data model
- **Spec first:** a `computer-access` record in `commons/spec`: id, person, computer, level (`look`, `folders`, `machine`), folders (from
  the offer list), approval (`ask_each`, `no_ask`), hub_data, granted_by_person_id, valid_from, valid_to, revoked_at, provenance, hlc. Not a
  `Grant`: one action string, no level or folders. `use:code` stays the feature gate, deny wins.
- **`coding_computers`:** `person_id` becomes `paired_by_person_id`; add `ceiling`, `offered_folders` and `hub_host`, all reported by the
  helper and read-only on the hub; `platform` adds `linux`. Migration: each paired computer gives its person a `folders` grant with `ask_each`.
- **`computer_audit`** (hub-internal): computer, person, session, kind (`grant_changed`, `started`, `asked`, `answered_yes`, `answered_no`,
  `ran`, `exit`, `stopped`, `revoked`), command text on `asked` only, time. Triggers refuse UPDATE and DELETE except the retention job. The
  hub writes each row when it decides; no frame writes one; `ran` and `exit` are shown as reported by the computer.
- **Who sees it (rule 6a, owner exception of 2026-12-16):** the person sees their own rows. Admins see each running session's person and level
  and the command audit, command text included, and the Code screen tells people so. Rows are kept 90 days.

## Revoke, see and stop
Deleting a grant stops that person's sessions there and voids open cards; the channel rechecks key and grant every message and 4 seconds. Unpairing closes it with 4401 (today). An admin's **Computers** page in Settings lists the grants, people by computers
(level, approval, hub data, the whole machine sentence), who is running a session there at which level, and the command audit, with one stop
for all sessions on a computer (rule 6a, owner exception). Each person sees and stops their own sessions on the Code screen. A `shadcndashboard` page on
existing Code sessions data (S6).

## Installer
macOS: a signed, notarized `.pkg` (compiled helper, LaunchAgent, stop-key app); first run takes the pairing code, shows the certificate
fingerprint, and asks the Mac's admin password before setting the ceiling and offer list. Linux: `.deb`, `.rpm` and a tarball with a systemd
user unit, bubblewrap and the AppArmor profile. Updates use the catalog envelope (U1 to U6). Uninstall removes everything.

## Threat review
| Threat | Control |
|---|---|
| G1. A non-admin grants access | Admin-only routes (`isOwnerOrAdmin`); each change writes a settings audit row |
| G2. A stolen hub widens a computer | Ceiling and offer list live on the computer; the helper drops anything over them (keeps P7) |
| G3. The agent forges or erases audit | Hub writes rows at decision time; no frame writes audit; append-only |
| G4. The agent answers its own card | Answers come only from the grantee's hub session; a stolen key's channel gets nothing to approve |
| G5. A card misleads | Whole command and folder shown; no "always"; a changed command is a new card |
| G6. Whole machine outlives stop | Said on screen; the card is the control there |
| G7. Revoke leaves work running | Per-message recheck, `stop`, `killTree`; tested within 5 seconds |
| G8. Hub data read on the hub's computer | Refuse list and sandbox deny; whole machine needs `hub_data`. Today `hub.db` is mode 644 in a 755 folder, readable by any account on that Mac: slice 0 fixes it |
| G9. Repo text steers the agent | Every command asks; no network when sandboxed |
| G10. A minor reaches further | Admission, `adultWhoAllowed` and feature access run first |

Accepted: in whole machine the card is judgment, not a boundary.

## Reuse check
Reused: `helper/src/` (pairing, Keychain, sandbox and probe, folder walk, `killTree`, stop key, update envelope); the channel, key recheck and
4401 revoke (`lib/codingComputers.ts`); admission (`lib/apiKeys.ts`); grant-change rows (`lib/settingsAudit.ts`). Not `tool_audit`: an
adult's temporary chat drops its rows. Prebuilt: Anthropic's sandbox-runtime (Seatbelt, bubblewrap, proxy) is slice 7's first candidate
if it passes the probes; Landlock has no per-host network rule; Tailscale SSH hands over a shell.

## Slices, each with a failing test first
0. Hub data modes: as a second account, reading `hub.db` fails.
1. Grants: an adult with no grant cannot start a session; a non-admin gets 403; a grant over the ceiling is clipped; a child without an
   adult's allow is refused; revoking mid-session ends it within 5 seconds.
2. Cards: two commands give two cards; never `always`; a folder with `opencode.json` is refused; silence rejects.
3. Audit: UPDATE and DELETE fail; an `audit` frame is dropped; the admin view names person, level and commands and nothing else of a session.
4. Look only on macOS: a write in the granted folder fails, a read works.
5. Whole machine: refused over the ceiling, and on the hub's computer without `hub_data`; the screen sentence is present.
6. Computers page: grants, session counts, stop.
7. Linux helper: canary, look-only write, network blocked; no bubblewrap refuses.
8. Installers on a clean Mac and Ubuntu.

## Rules and owner choices
Rules read: 0, 6a, C3, C7, D1 (untouched: no desktop here). The owner answered on 2026-12-16:
- Whole machine is built with asking always on: nobody, admins included, can set `no_ask` for `machine`.
- Admins see who runs what: the exception is now in rule 6a.
- No fixed bar for minors. Access is per person, default none, and the existing gates still apply. C3 is unchanged.
- Installers stay unsigned for now.

Architect verdict (2026-12-16): APPROVED.

## Supersedes
In `other-computers-2026-12-16.md`: "Who" (now admin grants), and for whole machine only, "Without one of the two, the helper refuses" and
"Files and keys". In its threat review: P2's per-person pairing (an admin pairs); P7's allow list becomes the offer list, and its push and
new-host clicks hold only when sandboxed; and for whole machine only, "No sandbox, no session", "Inside the sandbox" and the accepted risk.
The rest stands. Any spec record of the computer changes in `commons/spec` first.
