#!/usr/bin/env bash
set -euo pipefail

# Deploy to VPS: rsync this repo to /var/www/<NAME>, then run post_deploy.sh there.
# Usage: DEPLOY_HOST=root@<server> ./deploy.sh [path-to-ssh-private-key]
#   Or set SSH_PRIVATE_KEY (or DEPLOY_SSH_KEY) with the key path.
#   DEPLOY_KNOWN_HOSTS_FILE, if set, pins the server's host key; without it
#   the first connection trusts whatever key the server presents.
# Called by GitHub Action; key and host come from its secrets and variables.

CONFIG_FILE="app.config"
VPS_HOST="${DEPLOY_HOST:-}"
if [[ -z "$VPS_HOST" ]]; then
  echo "ERROR: set DEPLOY_HOST (e.g. root@example.com)"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# The workflow verifies in its own step, before any secret is in the
# environment, and sets SKIP_VERIFY=1 here: verify.sh runs `npm ci`, and a
# dependency's install script would otherwise run with every production secret
# readable in its environment.
if [[ "${SKIP_VERIFY:-}" != "1" ]]; then
  echo "=== Verify before deploy ==="
  ./verify.sh
fi

if [[ ! -f "$CONFIG_FILE" ]]; then
  echo "ERROR: $CONFIG_FILE not found in $SCRIPT_DIR"
  exit 1
fi

# NAME from config (lines starting with # are ignored)
NAME=$(grep -E '^NAME=' "$CONFIG_FILE" | cut -d= -f2-)
if [[ -z "$NAME" ]]; then
  echo "ERROR: NAME not found in $CONFIG_FILE"
  exit 1
fi

# SSH key: first argument, or env SSH_PRIVATE_KEY, or DEPLOY_SSH_KEY
SSH_KEY="${1:-${SSH_PRIVATE_KEY:-${DEPLOY_SSH_KEY:-}}}"
if [[ -z "$SSH_KEY" ]]; then
  echo "ERROR: Pass SSH private key path as first argument or set SSH_PRIVATE_KEY / DEPLOY_SSH_KEY"
  exit 1
fi
if [[ ! -f "$SSH_KEY" ]]; then
  echo "ERROR: SSH key file not found: $SSH_KEY"
  exit 1
fi

RSYNC_DEST="$VPS_HOST:/var/www/$NAME"
if [[ -n "${DEPLOY_KNOWN_HOSTS_FILE:-}" ]]; then
  SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$DEPLOY_KNOWN_HOSTS_FILE")
else
  SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=accept-new)
fi

echo "=== Deploying to $RSYNC_DEST ==="
rsync -avz --delete --chown=root:root \
  -e "ssh ${SSH_OPTS[*]}" \
  --exclude node_modules \
  --exclude .git \
  --exclude build \
  --exclude data \
  --exclude .react-router \
  --exclude ".env*" \
  --exclude "*.log" \
  . "$RSYNC_DEST"

echo "=== Running post_deploy.sh on VPS ==="
ssh "${SSH_OPTS[@]}" "$VPS_HOST" "cd /var/www/$NAME && chmod +x post_deploy.sh && ./post_deploy.sh"

echo "=== Deploy finished ==="
