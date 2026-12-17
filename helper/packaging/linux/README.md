# MaiPai computer helper for Linux

Let the coding agent on your hub work in folders on this computer, inside a bubblewrap sandbox. This is an early, unsigned version. It has not been tried on a freshly installed machine.

## Install it

You need bubblewrap. From the `.deb`, run `sudo apt install ./maipai-helper_*.deb`. From the tarball, run `./install.sh`.

Then pair, allow a folder and start it.

1. `maipai-helper pair https://hub.example.com ABCD2345`
2. `maipai-helper allow ~/Projects/thermostat`
3. `systemctl --user enable --now maipai-helper`

An admin can give look only or chosen folders. Whole machine is turned off for now.

## If it says it has no sandbox

Ubuntu 24.04 and newer block bubblewrap. To allow it, copy `maipai-bwrap.apparmor` to `/etc/apparmor.d/` and run `sudo apparmor_parser -r /etc/apparmor.d/maipai-bwrap.apparmor`. This allows every program that runs bubblewrap, not only the helper, so decide first.

## What differs from a Mac

- There is no menu bar button and no desktop control. `maipai-helper stop` ends the agent.
- The key is kept in a file only your account can read.
- The sandbox cannot stop the agent making a new `.git` folder deeper inside a granted folder. After the session the helper renames it to `.git.from-agent-...`, so its hooks do not run. Look through it before you delete or restore it.
