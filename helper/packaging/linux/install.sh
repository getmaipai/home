#!/bin/sh
# Installs the MaiPai computer helper for this account only. Needs bubblewrap. Changes no system setting.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
command -v bwrap >/dev/null 2>&1 || { echo "Install bubblewrap first (for example: sudo apt install bubblewrap), then run this again."; exit 1; }
mkdir -p "$HOME/.local/bin" "$HOME/.config/systemd/user"
install -m 755 "$here/maipai-helper" "$HOME/.local/bin/maipai-helper"
install -m 644 "$here/maipai-helper.service" "$HOME/.config/systemd/user/maipai-helper.service"
echo "Installed. Next: maipai-helper pair <hub> <code>, then enable the maipai-helper user service."
echo "Access here can be look only or chosen folders. Whole machine is turned off for now."
