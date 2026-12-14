#!/usr/bin/env bash
# One measured archiver run against wpa-mock. Prints one result line.
#   run.sh <label> <mode: loop|lanes> <region side> <painted: 0|1> <lanes> <per_lane_rate> <global_rate> <stop_after> [concurrency]
# Samples the archiver's VmRSS every 0.5 s and its CPU (utime+stime) between t=10 s and the end.
# LAT=40ms injects mock latency. Painted runs serve random bodies from $WORK/samples/*.png.
# Needs `cargo build --release -p wplace-archive -p wpa-mock` first.
set -euo pipefail
label=$1 mode=$2 side=$3 painted=$4 lanes=$5 plr=$6 grate=$7 stop=$8 conc=${9:-512}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
BIN=$ROOT/target/release
WORK=${WORK:-/tmp/wpa-measure}
W=$WORK/work/$label
if [[ ! -d $WORK/samples ]]; then
  mkdir -p "$WORK/samples"
  for i in 1 2 3; do head -c 16384 /dev/urandom > "$WORK/samples/s$i.png"; done
fi
rm -rf "$W"; mkdir -p "$W/tiles"
last=$((side - 1))
region="region = { x = [0, $last], y = [0, $last] }"
[[ $side == 2048 ]] && region=""
if [[ $mode == lanes ]]; then
  base='http://[::1]:8787'
  egress="[egress]
prefix = \"fd77:a4c::/64\"
addresses = $lanes
spread = \"flat\"
per_lane_rate = $plr"
else
  base='http://127.0.0.1:8787'
  egress=""
fi
cat > "$W/config.toml" <<EOF
[source]
base_url = "$base"
path_tmpl = "/files/s0/tiles/{x}/{y}.png"
$region
[runtime]
fetch_concurrency = $conc
stop_after = "$stop"
$egress
[politeness]
global_max_rate = $grate
min_poll_interval = "5s"
max_poll_interval = "24h"
user_agent = "wplace-archive/0.1"
[baseline]
refetch_404_every = "6h"
[storage]
path = "$W/archive"
EOF
sample=""
[[ $painted == 1 ]] && sample="--sample-dir $WORK/samples --sample-fallback"
listen=127.0.0.1:8787
[[ $mode == lanes ]] && listen='[::1]:8787'

inner="
  $BIN/wpa-mock --listen '$listen' --root '$W/tiles' $sample ${LAT:+--inject-latency $LAT} >'$W/mock.log' 2>&1 &
  mock=\$!
  sleep 0.5
  $BIN/wplace-archive '$W/config.toml' >'$W/archiver.log' 2>&1 &
  a=\$!
  $HERE/sample.sh \$a '$W/samples.tsv'
  wait \$a || true
  kill \$mock
"
if [[ $mode == lanes ]]; then
  "$ROOT/scripts/lanes-sandbox.sh" -- bash -c "$inner"
else
  bash -c "$inner"
fi
python3 -I "$HERE/summarize.py" "$label" "$W"
