#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_SCRIPT="$(cd "$SCRIPT_DIR/.." && pwd)/local-server.mjs"
SERVICE_NAME="profile-hover-42-server.service"
SERVICE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
SERVICE_PATH="$SERVICE_DIR/$SERVICE_NAME"

find_node() {
  local found
  found="$(command -v node || true)"
  if [ -n "$found" ]; then
    echo "$found"
    return 0
  fi
  for candidate in /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node" "$HOME"/.nvm/versions/node/*/bin/node; do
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
  echo "Node.js v18+ not found. Attempting to install via system package manager..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y nodejs
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --noconfirm nodejs
  elif command -v zypper >/dev/null 2>&1; then
    sudo zypper install -y nodejs
  fi
  NODE_BIN="$(find_node || true)"
fi

if [ -z "$NODE_BIN" ] || [ "$(node_major "$NODE_BIN")" -lt 18 ]; then
  echo "Node.js (v18+) is required. Install it from https://nodejs.org and run this script again." >&2
  exit 1
fi

if ! command -v systemctl >/dev/null 2>&1 || ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "systemd --user is not available in this session." >&2
  echo "You can run the server directly with:" >&2
  echo "  $NODE_BIN \"$SERVER_SCRIPT\"" >&2
  exit 1
fi

mkdir -p "$SERVICE_DIR"

cat > "$SERVICE_PATH" <<EOF
[Unit]
Description=1337 Discord Profile Hover local server
After=network.target

[Service]
Type=simple
ExecStart=${NODE_BIN} "${SERVER_SCRIPT}"
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE_NAME"

echo "Installed and started systemd user service:"
echo "  $SERVICE_PATH"
echo "Check status/logs with:"
echo "  systemctl --user status $SERVICE_NAME"
echo "  journalctl --user -u $SERVICE_NAME -f"
