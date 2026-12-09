#!/usr/bin/env bash
# sample.sh <pid> <out.tsv>: every 0.5 s, write "elapsed_s rss_kb cpu_ticks threads" until pid exits.
pid=$1 out=$2
start=$(date +%s%N)
: > "$out"
while [[ -r /proc/$pid/status ]]; do
  rss=$(awk '/^VmRSS/{print $2}' /proc/$pid/status 2>/dev/null) || break
  thr=$(awk '/^Threads/{print $2}' /proc/$pid/status 2>/dev/null) || break
  cpu=$(awk '{print $14+$15}' /proc/$pid/stat 2>/dev/null) || break
  [[ -n $rss ]] || break
  now=$(date +%s%N)
  echo "$(( (now - start) / 1000000 )) $rss $cpu $thr" >> "$out"
  sleep 0.5
done
