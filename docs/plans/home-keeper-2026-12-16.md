# Home keeper: notice a dead hub, repair it, tell the admin (2026-12-16)

A small root service, separate from Home, checks every 20 seconds that Home answers. When it stays down and no install is running, the keeper
clears our own leftover progress pages, restarts Home and, as a last step, reinstalls a version that can open the database. The Stack tells the admin.

HOME-KEEPER-01. Builds on WATCH-01 (owner, 2026-09-16: "the watcher is its own process" that the install registers with the OS) and on
SHIP-FIX-2 and SHIP-FIX-3 (`cd0f04ae2`, 2026-12-16).

## What went wrong on 2026-12-16
A ship failed its health check and rolled back. The rollback put schema-185 code over a schema-187 database, which refuses to open, and two
install-progress pages kept ports 3000 and 3001. SHIP-FIX-2 and 3 stop both causes. Nothing noticed the dead hub, and that gap is what this note closes.

## Reuse check (principle 6)
- **launchd `KeepAlive` alone.** Already on Home's plist, and it restarts a crashed process. It cannot see a process that runs but does not
  answer, cannot clear a port held by another process, cannot pick a version, and restarting the 2026-12-16 hub would loop forever. Kept as the first layer.
- **monit, supervisord, systemd `WatchdogSec`.** Each restarts a unit on a failed check. None knows our install lock, schema check or
  verified copy, and monit and supervisord are a new dependency on every install. The repair has to be `install.sh`, so the shipped part is
  launchd or systemd running a short loop that calls it.
- **`scripts/studio/host-guard`.** Studio only, machine-level (file events, reboots); not shipped to households. Left as is.

## Why the keeper is not inside the Stack
- The Stack is the console user's LaunchAgent (`com.maipai.stack`). Restarting Home's root LaunchDaemon, stopping root progress servers and
  installing all need root, so a Stack-side repair needs a new sudoers rule.
- The Stack's ownership table gives Home "the watchdog above it" and the Stack only its own unit (Stack `AGENTS.md`, "Install and service").
- So the split is: the **keeper** (Home-owned, root) detects and repairs; the **Stack** (user, already running, already has the admin's
  Telegram, ntfy, email and webhook notifiers) delivers the alert. Each side watches the other's heartbeat.

## The keeper
- **Where it lives.** `/usr/local/libexec/maipai-home-keeper`, a copy outside the install tree, so a broken install cannot break it.
  `/Library/LaunchDaemons/com.maipai.home-keeper.plist`, `KeepAlive`, `ThrottleInterval 60`. On Linux, a root systemd unit beside `maipai-home`.
  Home's installer, which already runs as root, places both. It is a thin loop; repair logic stays in `install.sh` (one definition).
- **Probe.** The port comes from the one place it is set: `PORT` in Home's plist or unit (default 3000). Down means `GET /` does not
  return 200 within 5 s three times in a row, 20 s apart, and Home's process has run longer than 2 minutes.
- **Stand-down (never fight a ship).** No action while any of these holds: `<root>/.install.lock` names a live pid (new, written by
  `install.sh` for its whole run); `data/local-app/maintenance.json` is fresh; `<root>/.keeper/paused-until` is in the future (`ship.sh`,
  `bun stop` and an admin may set it); Home's service is disabled in launchd.
- **Repair** runs `maipai-promote --repair` (new mode). The helper extracts `install.sh` from the newest commit on `main` in its root-owned
  mirror, so the newest guards run even when the installed tree is old, then runs `install.sh --repair`:
  1. Stop leftover progress servers, ours only: matched by the install's full `server.ts` path and its pid file, and only with no live install lock.
  2. `launchctl kickstart -k system/com.maipai.home`, then wait up to 90 s for 200. Healthy: done.
  3. Still down, and the installed release cannot open the database (`release_schema` below the database's `user_version`) or the tree
     fails its check: pick a tag (below), take and verify a data copy (`verified_snapshot` rules), install it. If the copy cannot be
     verified, change nothing and report.
- **Which version.** `<root>/known-good.jsonl` gets `{tag, schema, healthyAt}` after every passed ship health check and once a day while
  healthy. Pick the newest entry whose schema equals the database's; else the newest published tag whose schema is at least the database's.
  Never a tag whose schema is below the database's. No match: change nothing, report "needs you".
- **Bounds.** Per episode: one cleanup, two restarts, one reinstall. An episode ends after 30 minutes healthy. Three episodes in 24 hours, or a
  failed reinstall, puts the keeper in `needs_you`: it probes and reports but repairs nothing until Home has been healthy for 30 minutes.
- **Never.** It never deletes or replaces a database without a verified copy, never runs while an install runs, and never touches another
  program's processes.
- **Status.** `/usr/local/var/maipai-home-keeper/status.json` (root, mode 0644), typed only (rule 6a): heartbeat, state (`ok`, `down`,
  `repairing`, `repaired`, `needs_you`), since, last step (`cleanup`, `restart`, `reinstall`), result code (`ok`, `port_held`,
  `schema_ahead`, `no_matching_tag`, `copy_unverified`, `install_failed`), tag and schema numbers, and step timings. No log text. The
  reader maps each code to its plain-words line.

## Telling the admin while Home is down
- **Stack (recommended).** A Stack timer reads `status.json` every 30 s and sends through the notifiers the admin already turned on:
  "MaiPai Home stopped answering at 14:02. It restarted it and Home is back." or "...could not fix it: the installed version cannot read
  your data. Nothing was deleted. Open the Stack admin page for the steps." A heartbeat older than 2 minutes sends "the Home keeper is not running".
  This widens the Stack rule "notifies its own admin about itself" to the Home on the same computer, so it needs an owner-approved line in
  the Stack's `AGENTS.md` before K6 is built.
- **Without that rule change** nothing tells the admin while Home is down; the keeper still repairs, and Home reports it once back.
- **When Home is back** it reads `status.json` into its existing notification and Repairs paths (rule S6), and raises a Repairs item when
  the keeper's heartbeat is stale.

## Privilege
- **No new privilege:** the Stack reading `status.json` and alerting; `known-good.jsonl`, the install lock and `--repair`, all written or
  run by the installer and helper that are already root.
- **Root, no new sudoers rule:** the keeper LaunchDaemon, placed by the root installer. This adds one always-running root process.
- **Not chosen:** a Stack-side repair would need `<console user> ALL=(root) NOPASSWD: /usr/local/libexec/maipai-home-keeper --repair`
  (exact argument, no wildcard), and it breaks the Stack's ownership table.
- **Already too wide:** `/etc/sudoers.d/maipai-promote` allows `maipai-promote *`. The helper checks its own arguments, so this is safe
  today; narrowing it to the four forms is follow-up K8.

## Build slices (each test fails first)
- **K1** `install.sh` writes `.install.lock` for its run and `known-good.jsonl` after the health pass. Test: `scripts/installKeeper.test.ts` on a fake root.
- **K2** `pick_repair_tag`: table test (database 187, installed 185, known-good 187 and 185 picks 187; nothing at or above 187 refuses with exit 3).
- **K3** `install.sh --repair` and `maipai-promote --repair`: a fake `launchctl` and a fake progress server; a live install lock blocks every
  step; an unverified copy changes nothing.
- **K4** the keeper loop with a stub probe: three misses start one repair; a fourth episode in 24 h gives `needs_you`; maintenance and the lock stand it down.
- **K5** install and uninstall place and remove the keeper plist and copy (Linux unit too). Test: `scripts/installHome.test.ts` fixture.
- **K6** (after the Stack rule change) Stack `startHomeKeeperWatch()`: fixture files produce exactly one alert per state change.
- **K7** Home reads `status.json` into notifications and Repairs.
- **K8** narrow the promote sudoers rule to its four forms.
- **Acceptance:** a scratch install on a scratch root and port, with a schema-ahead database and a stale progress server, is repaired within
  5 minutes with one alert and the database unchanged. Never on the live hub.

## Supersedes
ENGINE-HOST-06 (WATCH-01) for the hub itself: the keeper is that independent watcher for Home. What ENGINE-HOST-06 keeps: watching the
engines, pressure samples and the facts-first diagnosis. Also WATCH-01's alert path (the watcher sending Telegram itself with the hub's own channel settings) for the hub-down case: the Stack's operator
notifiers deliver it instead, so there is one channel definition. The scope of `scripts/studio/host-guard` is unchanged (machine-level, Studio only).
