#!/bin/sh
# Removes what install.sh put in place, and the helper's own files and key.
set -u
tool="$HOME/.local/bin/maipai-helper"
[ -x "$tool" ] && "$tool" stop
command -v systemctl >/dev/null 2>&1 && systemctl --user disable maipai-helper 2>/dev/null
rm -f "$tool" "$HOME/.config/systemd/user/maipai-helper.service"
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/maipai-helper"
echo "Removed. Also unpair this computer in Home, under Settings."
