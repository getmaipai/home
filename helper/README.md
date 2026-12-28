# MaiPai computer helper

Let the coding agent on your hub work in folders on your own Mac. You choose the folders on the Mac, the agent runs in a macOS sandbox there, and you can stop it even when the hub is unreachable.

This is an early version for developers. It has no signed release yet. Linux uses bubblewrap: see [the Linux notes](packaging/linux/README.md).

An admin can give look only or chosen folders. Whole machine is turned off for now.

## Build the installers

Run `bun helper/packaging/build.ts`. It writes an unsigned macOS `.pkg` and, for Linux, a tarball and a `.deb` to `helper/dist/`. It installs nothing. The installers have not been tried on a freshly installed machine.

On a Mac, the package installs a service that connects at login once you have paired. `/usr/local/libexec/maipai-helper/uninstall.sh` removes it.

## Set it up

You need Bun, this repository, and a pairing code from your hub.

1. Pair: `bun helper/src/cli.ts pair https://hub.example.com ABCD2345`. Check that the certificate fingerprint matches, then type `yes`.
2. Allow a folder: `bun helper/src/cli.ts allow ~/Projects/thermostat`.
3. Install the pinned agent, which is Pi plus the code agent's guard, approval and subagent extensions (`extensions` is the folder holding them; the signed release names each file's hash): `bun helper/src/cli.ts install-agent release.json pi extensions --test-root test-root.pem`.
4. Build the stop button: `bun helper/src/cli.ts build-indicator`.
5. Connect: `bun helper/src/cli.ts connect --test-root test-root.pem`.

The catalog's signing key is not built in yet, so steps 3 and 5 need a test key and a release you signed with it.

## Stop it

Press Control-Option-Command-period, choose **Stop the agent** in the menu bar, or run `bun helper/src/cli.ts stop`. None of these needs the hub. The hub is told later.

## Desktop control

You can list an app, then capture one of its windows, click in it or type into it. It is off until you turn it on, every step asks you to type `yes`, and only an adult's computer can use it. Nothing drives it from the hub yet, and the picture never leaves your Mac.

1. Build it and the stop button: `bun helper/src/cli.ts desktop build`, then `bun helper/src/cli.ts build-indicator`.
2. In System Settings, allow Screen Recording and Accessibility for the app you run it from.
3. List an app: `bun helper/src/cli.ts desktop allow com.apple.Notes`.
4. Turn it on: `bun helper/src/cli.ts desktop on`.
5. Try a step: `bun helper/src/cli.ts desktop type com.apple.Notes "milk"`.

The stop key and `stop` turn it off. Known terminals and password apps cannot be listed, but the list cannot name every app that holds secrets. It has been tested with stand-ins only, not on a real screen.

## What the agent can reach

| Can | Cannot |
|---|---|
| Read and write the one folder of the session | Read your home folder or keychain |
| Run system programs and developer tools | Reach any host except your hub's coding gateway |
| Commit with git | Change git hooks or git config |

Before every session the helper tries to break out of its own sandbox. If it can, or the sandbox is missing, nothing starts. Your key stays in the macOS Keychain.

## Not done yet

- Updates are checked and stored, but nothing runs the stored build yet, and the helper does not download them.
- It has not been run against a real hub, on a second computer or under a separate user account.
- Windows and Linux are not supported.

## Test

Run `bun test` in `helper/`. The tests use temporary folders, a stand-in hub and one temporary Keychain entry that they delete.
