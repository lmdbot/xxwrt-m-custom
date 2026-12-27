#!/usr/bin/env bash
# Sourced by both the publisher and the read/write smoke test.
set -euo pipefail
for name in UPDATE_HOST UPDATE_USER UPDATE_PRIVATE_KEY UPDATE_KNOWN_HOSTS; do
  if [[ -z "${!name:-}" ]]; then
    echo "::error::Missing deployment setting: $name"
    exit 1
  fi
done
[[ "$UPDATE_USER" =~ ^[a-zA-Z_][a-zA-Z0-9_.-]*$ ]] || { echo "::error::Invalid deployment account"; exit 1; }

# Accept the original public host secret even when it is a DNS name. Connect
# only to the validated IPv4 address; do not resolve the hostname again in SSH.
UPDATE_IP="$(python3 - <<'PY'
import ipaddress
import os
import socket
import sys

host = os.environ['UPDATE_HOST']
try:
    addresses = socket.getaddrinfo(host, 22, socket.AF_INET, socket.SOCK_STREAM)
except (OSError, UnicodeError):
    sys.exit('::error::Cannot resolve XXWRT_UPDATE_SSH_HOST to a public IPv4 address')
for result in addresses:
    ip = ipaddress.IPv4Address(result[4][0])
    if ip.is_global and not ip.is_multicast and not ip.is_reserved:
        print(ip)
        break
else:
    sys.exit('::error::Set XXWRT_UPDATE_SSH_HOST to the public IPv4 address of the Aliyun server')
PY
)"
umask 077
SSH_DIR="$(mktemp -d "$RUNNER_TEMP/xxwrt-ssh.XXXXXXXX")"
trap 'rm -rf "$SSH_DIR"' EXIT
printf '%s\n' "$UPDATE_PRIVATE_KEY" > "$SSH_DIR/id_deploy"
printf '%s\n' "$UPDATE_KNOWN_HOSTS" > "$SSH_DIR/known_hosts"
unset UPDATE_PRIVATE_KEY UPDATE_KNOWN_HOSTS

PIN="$UPDATE_IP"
if ! ssh-keygen -F "$PIN" -f "$SSH_DIR/known_hosts" >/dev/null; then
  PIN="$UPDATE_HOST"
  if ! [[ "$PIN" =~ ^[a-zA-Z0-9.-]+$ ]] || ! ssh-keygen -F "$PIN" -f "$SSH_DIR/known_hosts" >/dev/null; then
    echo "::error::No verified public server key in XXWRT_UPDATE_SSH_KNOWN_HOSTS"
    exit 1
  fi
fi
OPTIONS=( -4 -i "$SSH_DIR/id_deploy" -o IdentitiesOnly=yes -o BatchMode=yes
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$SSH_DIR/known_hosts"
  -o GlobalKnownHostsFile=/dev/null -o HostKeyAlias="$PIN" -o ConnectTimeout=15
  -o ConnectionAttempts=3 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 )
SSH_OPTIONS=( "${OPTIONS[@]}" -p 22 )
SCP_OPTIONS=( "${OPTIONS[@]}" -P 22 )
DEST="${UPDATE_USER}@${UPDATE_IP}"
REMOTE_DIR=/srv/app-updates
