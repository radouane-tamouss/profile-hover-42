#!/usr/bin/env bash
set -euo pipefail

LABEL="com.profile-hover-42.local-server"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"

launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload -w "$PLIST_PATH" 2>/dev/null || true

if [ -f "$PLIST_PATH" ]; then
  rm -f "$PLIST_PATH"
  echo "Removed macOS LaunchAgent: $PLIST_PATH"
else
  echo "macOS LaunchAgent was not installed."
fi

echo "Stopped local server."
