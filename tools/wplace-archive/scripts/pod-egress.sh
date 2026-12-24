#!/usr/bin/env bash
# Keep a Kubernetes pod's routed /64 local and current. Runs as a sidecar with NET_ADMIN in the
# archiver's pod, whose macvlan attachment hears the LAN router's adverts.
#
# The pod's /64 is the delegated prefix (the LAN /64 cut to DELEGATED_LEN bits) with SUBNET_ID
# in the bits up to /64. The router routes it to the pod; this script routes all of it to
# loopback, so the archiver can send from any address in it, and writes it to PREFIX_FILE.
# When the delegated prefix changes, it moves the route and rewrites the file.
#
#   SUBNET_ID=10 scripts/pod-egress.sh
#
# SUBNET_ID      hex /64 ID within the delegated prefix (required)
# DELEGATED_LEN  delegated prefix length, 48 to 63 (default 56)
# INTERFACE      the attachment that hears router adverts (default net1)
# PREFIX_FILE    where the current /64 is written (default /run/egress/prefix)
# EVERY          seconds between checks (default 30)
set -euo pipefail

: "${SUBNET_ID:?SUBNET_ID is required}"
DELEGATED_LEN=${DELEGATED_LEN:-56}
INTERFACE=${INTERFACE:-net1}
PREFIX_FILE=${PREFIX_FILE:-/run/egress/prefix}
EVERY=${EVERY:-30}

(( DELEGATED_LEN >= 48 && DELEGATED_LEN < 64 )) || {
  echo "DELEGATED_LEN must be from 48 to 63" >&2
  exit 1
}
subnet_bits=$((64 - DELEGATED_LEN))
subnet=$((16#$SUBNET_ID))
(( subnet < 1 << subnet_bits )) || {
  echo "SUBNET_ID $SUBNET_ID does not fit in a /$DELEGATED_LEN" >&2
  exit 1
}

# The LAN /64 the router advertises on INTERFACE, freshest first. Every global /64 route on
# the attachment comes from an advert, since the pod assigns it no address.
lan_prefix() {
  ip -6 route show dev "$INTERFACE" |
    awk '$1 ~ /\/64$/ && $1 !~ /^fe80:/ {
      expires = 0
      for (i = 2; i < NF; i++) if ($i == "expires") expires = $(i + 1) + 0
      print expires, $1
    }' |
    sort -rn | awk 'NR == 1 { print $2 }'
}

# This pod's /64 inside the delegated prefix that LAN /64 belongs to.
pod_prefix() {
  local address=${1%/*} head tail
  if [[ $address == *::* ]]; then head=${address%%::*} tail=${address#*::}; else head=$address tail=; fi
  local -a first last groups
  IFS=: read -ra first <<<"$head"
  IFS=: read -ra last <<<"$tail"
  groups=("${first[@]}")
  for ((i = ${#first[@]} + ${#last[@]}; i < 8; i++)); do groups+=(0); done
  groups+=("${last[@]}")
  local mask=$(((0xffff << subnet_bits) & 0xffff))
  printf '%x:%x:%x:%x::/64\n' "0x${groups[0]}" "0x${groups[1]}" "0x${groups[2]}" \
    $(((16#${groups[3]} & mask) | subnet))
}

# As the container's first process, bash ignores a stop it has no trap for, and would hold the
# pod until its grace period ends.
trap 'exit 0' TERM INT

current=
while true; do
  lan=$(lan_prefix)
  if [[ -z $lan ]]; then
    echo "no router advert on $INTERFACE yet" >&2
  else
    wanted=$(pod_prefix "$lan")
    if [[ $wanted != "$current" ]]; then
      ip -6 route replace local "$wanted" dev lo
      [[ -z $current ]] || ip -6 route del local "$current" dev lo || true
      printf '%s\n' "$wanted" >"$PREFIX_FILE.new"
      mv "$PREFIX_FILE.new" "$PREFIX_FILE"
      echo "egress prefix $wanted (LAN $lan)"
      current=$wanted
    fi
  fi
  # In the background, so a stop doesn't wait for it.
  sleep "$EVERY" &
  wait $!
done
