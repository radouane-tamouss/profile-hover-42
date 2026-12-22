#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="profile-hover-42-server.service"
SERVICE_PATH="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$SERVICE_NAME"

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  systemctl --user disable --now "$SERVICE_NAME" 2>/dev/null || true
fi

if [ -f "$SERVICE_PATH" ]; then
  rm -f "$SERVICE_PATH"
  echo "Removed systemd user service: $SERVICE_PATH"
else
  echo "systemd user service was not installed."
fi

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  systemctl --user daemon-reload
fi

echo "Stopped local server."
