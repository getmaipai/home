# Break-glass: sign-in broken, restore a backup, stop a runaway job

How-to for the owner or whoever runs the machine. Every command below exists in this repo. Where the repo has no command, the page says so instead of inventing one.

## Get in when sign-in is broken

1. **Wrong tries locked the account.** After 5 wrong tries in a row, sign-in locks for 30 seconds, then 2 minutes, 10 minutes and 1 hour on each repeat. The lock covers one person on one device, so the owner can try another device. A right code clears the count. Source: [Sign in](../user/sign-in.md).
2. **"This address is not one Home answers to."** Open Home by its own address. On a source checkout, `bun start` prints the URLs again when Home is already running (`scripts/app.sh`).
3. **The PIN is forgotten.** Another owner or admin can help (Settings, Household and people, People, Users). The repo has no command that reads or resets a PIN: Home stores only a hash.
4. **Nobody can sign in and an upgrade came just before.** On the installed Mac, run `sudo bash /usr/local/maipai-home/scripts/install.sh --rollback`. It installs the previous version and puts back the data copy taken before that upgrade. Your newer data moves to a folder named `data.rolled-back-` and the date. Source: [Install, upgrade, uninstall](../user/install-upgrade-uninstall.md).

If none of these fits, there is no other way in from this repo. Say so rather than editing the database by hand.

## Restore from the latest backup

Restoring needs an owner who can sign in. Full restore replaces the whole household database, including sign-ins (`backend/src/lib/restoreStaging.ts`).

1. Open **Settings**, **Backups, storage and updates**, **Backups**. The newest backup is at the top of the list.
2. Press **Restore** on it, read the warning, press **Yes, restore this backup**. The page then says **Ready to restore**. **Cancel restore** undoes it.
3. Restart Home. On a source checkout run `bun restart`. The swap happens at boot, before the database opens. You'll know it worked when the page no longer says **Ready to restore** and the people from that day are back.

Before it swaps, Home keeps the current database as `hub.db.pre-restore` in the data folder. Backups made before the file set was added bring back only people, memories and conversations. A backup from a newer version is refused.

To read a backup on a new computer, import the backup key from the emergency kit first (`backend/src/lib/backupKeyImport.ts`). Without the key the archive cannot be opened.

## Stop a runaway job

Dev jobs run through `scripts/jobs/job.sh`, each in its own process group. Start with the list:

```bash
bash scripts/jobs/job.sh list
bash scripts/jobs/job.sh top-cpu 3
```

- **A job you started in a terminal:** press Ctrl-C there, or send TERM to its `job.sh` process. The launcher stops the whole group.
- **A job past its time limit** stops by itself: tests at 15 minutes, builds at 10, other work at 30 (exit 124, "UNFINISHED").
- **A server whose worktree is gone:** `bash scripts/jobs/job.sh orphans`, then `bash scripts/jobs/job.sh orphans --stop`. It stops only recorded jobs whose pid still runs the recorded command.
- **A raw `bun test` left running for over 30 minutes:** `bash scripts/jobs/job.sh strays`, then `bash scripts/jobs/job.sh strays --stop`. It stops those exact pids.
- **The dev machine is held by a finished session:** `bash scripts/jobs/lease.sh status` shows the holder. A lease returns by itself when the holder's process ends or after 10 idle minutes.
- **Memory running out:** start heavy commands with `bash scripts/jobs/mem-watch.sh -- <command>`. It stops only its own command at critical pressure.
- **The local Home app:** `bun stop`.

`bash scripts/jobs/job.sh audit 30` shows what the launcher did, one line per action. Details: [Dev jobs](dev-jobs.md).
