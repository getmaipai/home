# T5: the coding agent's own interface in the terminal, and the driver lock (2026-12-16)

Design and safety note for parity item T5 with SC3. No code yet. The plain shell (T1 to T4) is built; this adds a second window, `agent`, that runs the pinned OpenCode terminal interface on the session's own store.

## What runs where
Inside the session's sandbox only: the same image, mount, host-only network and `agent` user as the shell. It talks only to the Stack's `/code/v1` with a key minted per attach, so floors, queue and caps hold as in Chat. No second CLI ships.

## The key never rides a command line
The fix is in the Stack's `exec`, not a workaround: the Stack writes the agent's config, with a key minted for this attach, to a memory-backed file inside the machine through the runtime's file copy (never the terminal's input, so nothing echoes or reaches shell history), readable by `agent` only, removed on detach. The same change stops `exec` passing secrets as arguments. The key is revoked when the window closes or `coding.paused` turns on.

## One driver at a time
The session view gains `driver: "agent" | "person" | "none"` (SC3). While the `agent` window has a live process, Home refuses new chat messages with "The agent is open in Terminal. Close it there to send from here." While a Home turn works, the window is not offered. The Stack enforces the same lock, so a second client cannot write the store.

## Who
The terminal gate as built: the person's own browser session, never a paired device; a child or teen only with the terminal switch on. The brake is unchanged, because a person or agent at this shell can do nothing the sandbox does not already allow; push, pull request and a new host stay Home clicks.

## Transcript
After the window closes, Home imports the store's new messages through `mapOpenCodeEvent` and `codingRedact`. A failed import shows "Some work happened in Terminal." and keeps nothing raw. Terminal bytes are never logged or stored.

## Failing tests first
A second driver is refused in both directions; the key appears in no argument list, log or event; pause kills the window and the key; an imported message with a secret is redacted; for a minor without the terminal switch the window is absent (C10): no control, no message.

## Supersedes
Parity item T5 in `code-web-parity-2026-12-15.md` where this is more specific, and its line 112 notice: the notice "Some work happened in Terminal." is shown only when the import fails.

Architect verdict (2026-12-16): APPROVED.
