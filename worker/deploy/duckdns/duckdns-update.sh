#!/usr/bin/env bash
set -euo pipefail

# duckdns-update.sh — keep a free DuckDNS subdomain pointed at this server.
# Fetches the current public IPv4 and pushes it to DuckDNS.
#
# Usage:
#   DUCKDNS_DOMAIN=my-worker DUCKDNS_TOKEN=xxxx-xxxx-xxxx-xxxx ./duckdns-update.sh
#
# Cron (every 5 minutes):
#   */5 * * * * DUCKDNS_DOMAIN=my-worker DUCKDNS_TOKEN=xxxx-xxxx-xxxx-xxxx /opt/whatssup/worker/deploy/duckdns/duckdns-update.sh
#
# The token lives in /opt/whatssup/duckdns.env (chmod 600) — NEVER hardcode it.

DOMAIN="${DUCKDNS_DOMAIN:-}"
TOKEN="${DUCKDNS_TOKEN:-}"
ENV_FILE="/opt/whatssup/duckdns.env"

if [[ -z "$DOMAIN" || -z "$TOKEN" ]]; then
  if [[ -f "$ENV_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$ENV_FILE"
  fi
fi

if [[ -z "$DOMAIN" || -z "$TOKEN" ]]; then
  echo "[duckdns] DUCKDNS_DOMAIN and DUCKDNS_TOKEN are required" >&2
  exit 1
fi

URL="https://www.duckdns.org/update?domains=${DOMAIN}&token=${TOKEN}&ip="

# DuckDNS auto-detects the requester's IP when ip= is empty, which is exactly
# the Oracle public (elastic) IP behind NAT. Fall back to a public-IP service
# only if the empty-ip call ever returns KO.
RESP=$(curl -fsS -m 20 "$URL" || true)

if [[ "$RESP" == "OK" ]]; then
  echo "[duckdns] $(date -Is) OK: ${DOMAIN}.duckdns.org updated"
elif [[ "$RESP" == *"KO"* ]]; then
  IP=$(curl -fsS -m 20 "https://api.ipify.org" || true)
  if [[ -n "$IP" ]]; then
    RESP=$(curl -fsS -m 20 "${URL}${IP}" || true)
    echo "[duckdns] $(date -Is) fallback result: ${RESP}"
  else
    echo "[duckdns] $(date -Is) KO and ipify unavailable" >&2
    exit 1
  fi
else
  echo "[duckdns] $(date -Is) unexpected response: ${RESP}" >&2
  exit 1
fi