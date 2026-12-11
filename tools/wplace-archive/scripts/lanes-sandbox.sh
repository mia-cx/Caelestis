#!/usr/bin/env bash
# Run a command in a private network namespace where PREFIX is local on loopback, so the
# archiver's IPv6 lanes can bind any address in it and reach a mock listening on [::1].
# Needs no root: an unprivileged user namespace owns the network namespace, and nothing on
# the host changes.
#
#   scripts/lanes-sandbox.sh [--prefix fd77:a4c::/56] -- <command...>
set -euo pipefail

PREFIX=fd77:a4c::/56
if [[ ${1:-} == --prefix ]]; then
  PREFIX=$2
  shift 2
fi
[[ ${1:-} == -- ]] && shift

exec unshare --user --map-root-user --net bash -c '
  set -e
  ip link set lo up
  ip -6 route add local "$0" dev lo
  echo 1 > /proc/sys/net/ipv6/ip_nonlocal_bind
  exec "$@"' "$PREFIX" "$@"
