#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_SCRIPT="$(cd "$SCRIPT_DIR/.." && pwd)/local-server.mjs"
LABEL="com.profile-hover-42.local-server"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_PATH="$HOME/Library/Logs/profile-hover-42-server.log"

find_node() {
  local found
  found="$(command -v node || true)"
  if [ -n "$found" ]; then
    echo "$found"
    return 0
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME"/.nvm/versions/node/*/bin/node; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

node_major() {
  "$1" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ] || [ "$(node_major "$NODE_BIN")" -lt 18 ]; then
  BREW_BIN="$(command -v brew || true)"
  [ -z "$BREW_BIN" ] && [ -x /opt/homebrew/bin/brew ] && BREW_BIN=/opt/homebrew/bin/brew
  [ -z "$BREW_BIN" ] && [ -x /usr/local/bin/brew ] && BREW_BIN=/usr/local/bin/brew
  if [ -n "$BREW_BIN" ]; then
    echo "Node.js v18+ not found. Installing via Homebrew..."
    "$BREW_BIN" install node
    NODE_BIN="$(find_node || true)"
  fi
fi

if [ -z "$NODE_BIN" ] || [ "$(node_major "$NODE_BIN")" -lt 18 ]; then
  echo "Node.js (v18+) is required. Install it from https://nodejs.org or via Homebrew (brew install node)." >&2
  exit 1
fi

mkdir -p "$PLIST_DIR" "$(dirname "$LOG_PATH")"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${SERVER_SCRIPT}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_PATH}</string>
</dict>
</plist>
EOF

UID_NUM="$(id -u)"
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$PLIST_PATH" 2>/dev/null || launchctl load -w "$PLIST_PATH"

echo "Installed macOS LaunchAgent:"
echo "  $PLIST_PATH"
echo "Logs:"
echo "  $LOG_PATH"
echo "Local server is running and will start automatically at login."
