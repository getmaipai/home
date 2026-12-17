#!/bin/sh
# Removes the MaiPai computer helper. Run it as yourself; it asks for your password only to remove the program files.
set -u
tool=/usr/local/libexec/maipai-helper/maipai-helper
[ -x "$tool" ] && "$tool" stop
launchctl bootout "gui/$(id -u)/com.maipai.helper" 2>/dev/null
security delete-generic-password -s com.maipai.helper -a helper-key >/dev/null 2>&1
rm -rf "$HOME/Library/Application Support/MaiPai Helper"
sudo rm -rf /usr/local/libexec/maipai-helper /usr/local/bin/maipai-helper /Library/LaunchAgents/com.maipai.helper.plist
sudo pkgutil --forget com.maipai.helper >/dev/null 2>&1
echo "Removed. Also unpair this computer in Home, under Settings."
