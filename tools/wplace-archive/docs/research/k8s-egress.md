# Running the archiver on the home k3s cluster: pods, addresses and egress

Measured on 9 December 2026 against `feat/wplace-timelapse` at `e8498072`. The home `/64` appears
below as `2001:db8:0:6700::/64`, and the router's link-local address as `fe80::<router>`: this
repository is public.

## Recommendation

**Run a few large pods, each with a block of addresses. Do not run one pod per address.**

1. **Start with two shards, one per node.** Each shard is a single-replica StatefulSet with its
   own PVC, and a required pod anti-affinity keeps the two on different nodes. Each shard owns a
   contiguous **Morton (Z-order) range** of tiles, with its boundaries snapped to multiples of
   4⁶ tiles. That keeps every timelapse page at levels 0–6 inside one shard (see
   [Whole-map scale](#whole-map-scale)). Size each pod's memory from the tiles it owns, up to
   145 MiB + 430 B per tile. For an even split, request 1.25 GiB and 500m CPU, with a 1.5 GiB
   limit.
2. **Give each pod a block of /128s from the home /64:** shard *k* gets the `/120` at
   `2001:db8:0:6700::b:k00`. Start each pod at 64 addresses (1,536 req/s at 24 req/s per address).
   Raise the count only after the neighbour-cache ramp test (step 4).
3. **Put the addresses in the pod with Multus and an `ipvlan` L2 attachment on `ens18`**, using
   `static` IPAM. The pod's `k8s.v1.cni.cncf.io/networks` annotation lists the shard's addresses
   in `ips`. Use ipvlan rather than macvlan: the nodes are Proxmox VMs, ipvlan sends every pod
   address from the VM's own MAC, and Proxmox's MAC filter defaults to on. The pod needs no
   `NET_ADMIN`, its addresses leave with its network namespace, and DAD still guards against
   collisions. The cluster has neither Multus nor the ipvlan and static plugins today, so this is
   two Helm charts plus plugin binaries in `/var/lib/rancher/k3s/data/cni`.
4. **Before scaling, ramp the address count against the ISP router** (64 → 128 → 256 per pod)
   and watch for timeouts and for other home devices losing IPv6. The router has to hold one
   neighbour entry for every active address, and its limit is unknown. A Linux router's default
   is 1,024 for the whole LAN.
5. **Fix two things in the archiver before sharding** (see [Whole-map scale](#whole-map-scale)):
   ownership by Morton range instead of a rectangle, and the activity prior's per-tile
   normalisation, which assumes a process watches the whole longitude band.

If installing Multus is not worth it yet, use a `hostNetwork` pod whose init container adds the
block to `ens18` with `nodad noprefixroute`, the way Athena runs today. It works with nothing
installed, but it gives the pod `NET_ADMIN` on the host network, and the addresses outlive the
pod.

### Why not one address per pod

At 256 addresses (6,144 req/s), the two shapes compare like this:

| | 256 pods × 1 address | 2 pods × 128 addresses |
| --- | --- | --- |
| Memory | 7.5–16 GiB: 256 × (11 MiB shim + 14–46 MiB archiver floor + 5–7 MiB tiles) | 1.3–2.0 GiB: 2 × (11 MiB + 0.63–0.98 GiB) |
| CPU | ≈ 4.4 cores: 256 × 0.017 cores, each nearly idle at 24 req/s | ≈ 0.9 cores: about 0.15 ms per request |
| Pod slots | 256, but only 106 are free (110 per node, minus the 66 and 48 running) | 2 |
| Rate budget | Stranded: a shard with hot tiles is capped at 24 req/s while ocean shards idle | Pooled: any of a shard's lanes serves any due tile |
| Learned state | 256 learned files, 256 journals, 256 PVCs (the store allows one writer per root) | 2 of each |
| Activity prior | Each process sees 1/256 of the changes | Each process sees half |
| Blast radius | 1/256 of the canvas per failure | 1/2 of the canvas per failure, back after a restart of seconds (full-canvas restore: 4.6 s) |
| 429 isolation | Per pod | Per address already: the lane pool holds only the address that got the 429 |

The small blast radius buys little. A crashed shard loses at most 5 minutes of learned cadence and
no revisions: the journal syncs every second. Its tiles go unpolled for one restart.

## Evidence

### 1. Archiver overhead per process

Release build, run against `wpa-mock` on the same VM (24 vCPU). Peak and median RSS are sampled
every 0.5 s from `/proc/<pid>/status`. "Painted" serves a 16 KiB body for every tile, the worst
case for memory. "Empty" serves 404 for every tile. Harness:
[`k8s-egress/run.sh`](k8s-egress/run.sh).

**Memory against working set.** Loopback, no injected latency, 512 in flight, `stop_after = "capture"`:

| Tiles | Empty: peak / median RSS | Painted: peak / median RSS | `learned.bin` empty / painted |
| ---: | ---: | ---: | ---: |
| 65,536 (256²) | 60 / 49 MiB | 101 / 91 MiB | 2.9 / 3.5 MB |
| 262,144 (512²) | 127 / 118 MiB | 209 / 180 MiB | 11.6 / 13.7 MB |
| 1,048,576 (1024²) | 331 / 312 MiB | 575 / 456 MiB | 46 / 55 MB |
| 4,194,304 (whole canvas) | **1,267** / 990 MiB | **1,864** / 1,440 MiB | 185 / 218 MB |

Memory grows linearly with the tiles a process owns:

- Peak RSS is about **20 MiB + 312 B per tile** when every tile is empty, and about
  **145 MiB + 430 B per tile** when every tile is painted. The canvas falls between the two.
  Each tile costs scheduler state in a `HashMap` plus a due-queue `BTreeSet` entry, and the store
  keeps an index entry for each painted tile.
- Peak sits about 28 % above the median. A checkpoint exports the whole scheduler state before
  writing it, so the export briefly doubles that state. Size the memory limit to the peak.
- At 4,096 tiles the floor is 13.7 MiB (empty) to 46 MiB (painted).
- A full-canvas restart (218 MB `learned.bin` plus a 773 MB journal) resumes in **4.6 s**, with
  a 1.78 GiB peak.

**Shard estimates** (peak RSS):

| Shard | Tiles | All empty | All painted |
| --- | ---: | ---: | ---: |
| 1/1 | 4,194,304 | 1.24 GiB | 1.82 GiB |
| 1/2 | 2,097,152 | 0.63 GiB | 0.98 GiB |
| 1/4 | 1,048,576 | 0.32 GiB | 0.56 GiB |
| 1/8 | 524,288 | 0.17 GiB | 0.35 GiB |
| 1/256 | 16,384 | ≈ 20 MiB | ≈ 50 MiB |

**Lanes and rate.** In the `scripts/lanes-sandbox.sh` network namespace, with *N* /128s from one
/64 and the mock 40 ms away. The region is 262,144 tiles, so the first pass outlasts the 40 s run.
CPU is utime + stime from second 10 to the end:

| Lanes | Target req/s | Achieved | Median / peak RSS | CPU cores | CPU per request |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 24 | 24 | 59 / 59 MiB | 0.017 | 708 µs |
| 1 | 768 | 555 | 65 / 67 MiB | 0.247 | 445 µs |
| 1 | 6,144 | 1,950 | 84 / 94 MiB | 0.551 | 283 µs |
| 32 | 32 | 31 | 62 / 79 MiB | 0.015 | 484 µs |
| 32 | 768 | 749 | 72 / 78 MiB | 0.148 | 198 µs |
| 32 | 6,144 | 5,200 | 129 / 144 MiB | 0.715 | 137 µs |
| 256 | 256 | 256 | 88 / 92 MiB | 0.069 | 270 µs |
| 256 | 768 | 760 | 95 / 105 MiB | 0.184 | 242 µs |
| 256 | 6,144 | 5,917 | 158 / 186 MiB | 0.873 | 148 µs |

- **A lane costs about 0.1 MiB.** At equal rate, 256 lanes take 23–29 MiB more than 32 or 1 lane
  ((87.6 − 58.7) / 255 = 113 KiB, and (95.0 − 72.0) / 224 = 103 KiB). That covers one reqwest
  `Client` per address plus its keep-alive connection. A rustls client alone costs 21 KiB: 256
  clients add 5.4 MiB, and the first one adds 0.8 MiB for the shared root store
  ([`clientcost.rs`](k8s-egress/clientcost.rs)). This run is plain HTTP, so TLS session buffers
  on each live connection are not in these numbers.
- **CPU scales with requests, not lanes:** 0.14–0.25 ms per request at 768 req/s and above, for a
  painted 16 KiB body hashed and journalled on every request. Real traffic is mostly 304 and 404,
  which cost less. A nearly idle process still costs about 0.015 cores.
- **A fast lane falls short of its target** because each lane's token bucket bursts 1 permit
  against a 1 ms timer. One lane delivered 555 req/s when asked for 768, and 1,950 when asked for
  6,144. At 192 req/s per lane, 32 lanes reach 85 % of target. At the production 24 req/s per
  lane, the shortfall is under 4 %, and Wplace caps an address at 28.5 req/s anyway
  (`apps/docs/wplace/Rate-limits.md`), so this never binds.
- Tokio starts one worker per CPU. In a pod with a CPU limit,
  [`available_parallelism`](https://doc.rust-lang.org/std/thread/fn.available_parallelism.html)
  reads the cgroup quota, so a 1-CPU pod gets about one worker, not one per node CPU.

### 2. Overhead per pod on this cluster

Read from the nodes' `/proc` and cgroup fs through an existing Longhorn pod's read-only host
mount:

| Component | Cost | Count |
| --- | --- | --- |
| `containerd-shim-runc-v2` (one per pod) | 15.7 / 17.8 MiB RSS, **11.2 / 10.9 MiB PSS** (node 1 / node 2 averages) | 66 / 48 |
| `pause` sandbox process | 22 KiB RSS | 66 / 48 |
| Sandbox container cgroup `memory.current` | 0.16–0.23 MiB, almost all kernel memory | 48 sampled |
| Kubelet pod limit | 110 per node ([`--max-pods`](https://kubernetes.io/docs/reference/command-line-tools-reference/kubelet/)), 106 free in total | |
| Multus thick daemon (per node, not per pod) | 100m CPU, 50 MiB, requests equal to limits ([manifest](https://github.com/k8snetworkplumbingwg/multus-cni/blob/master/deployments/multus-daemonset-thick.yml)) | 2 |

A pod costs about **11 MiB** before its container runs, plus its veth, netns and kubelet
bookkeeping, which are not measured separately. Kubernetes' own
[Pod Overhead](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-overhead/) exists to
account for exactly this. Its example is a VM-backed runtime at 120 MiB. runc is an order of
magnitude lighter, so pod count only matters at hundreds of pods.

Node headroom today: node 1 has 12 vCPU, 32 GiB, and 18.3 GiB in use; node 2 has 10 vCPU,
16 GiB, and 8.2 GiB in use.

### 3. Addresses per pod

See [Why not one address per pod](#why-not-one-address-per-pod). The per-process floor
(14–46 MiB), the per-pod floor (11 MiB) and per-tile state all scale with process count, while a
lane costs 0.1 MiB wherever it lives. Fewer, larger processes are therefore cheaper on every
axis except blast radius. The scheduler's value is that it spends one shared rate budget on
whichever tiles are due. Splitting addresses across pods splits that budget into fixed
allowances.

### 4. Getting addresses into pods on this cluster

**What the cluster has.** All of this was inspected read-only; nothing was installed or changed:

- k3s v1.34.13+k3s1, two Proxmox VMs (MAC OUI `bc:24:11`), each on `ens18`. Each node has a static
  IPv4 address and a SLAAC IPv6 address from the home /64 (`iface ens18 inet6 auto`).
- CNI: flannel `vxlan`, single-stack IPv4 (`podCIDRs` `10.42.0.0/24`, `10.42.1.0/24`). No
  Multus, no whereabouts, no CNI CRDs (Gateway API and NetBird CRDs only). kube-vip runs on
  `ens18`.
- The CNI binaries bundled in `/var/lib/rancher/k3s/data/current/bin` are `bandwidth`, `bridge`,
  `firewall`, `flannel`, `host-local`, `loopback` and `portmap`. There is no `ipvlan`, `macvlan`
  or `static`.
- Athena (this VM, not a node) already sends from 32 /128s, `::a:1`–`::a:20`, set with
  `nodad noprefixroute`. That proves the ISP router resolves extra on-link /128s in the /64.

**Why it has to be an on-link L2 address.** The ISP gives one /64 by SLAAC and no prefix
delegation, so nothing can route a sub-prefix to a node. Every source address must sit on the
LAN segment and answer the router's neighbour solicitations itself. Flannel cannot provide that,
and k3s cannot add IPv6 to this cluster anyway: "Dual-stack networking must be configured when
the cluster is first created. It cannot be enabled on an existing cluster once it has been
started as IPv4-only." ([k3s](https://docs.k3s.io/networking/basic-network-options))

| Option | How | For | Against |
| --- | --- | --- | --- |
| **Multus + ipvlan L2 + static IPAM** (recommended) | NAD `{"type":"ipvlan","master":"ens18","mode":"l2","capabilities":{"ips":true},"ipam":{"type":"static", …}}`; the pod annotation lists its block in `ips` | Pod netns isolation; one MAC per VM; no `NET_ADMIN`; addresses vanish with the pod; DAD stays on | Install `rke2-multus` and its CRD chart ([k3s guide](https://docs.k3s.io/networking/multus-ipams)) plus `ipvlan` and `static` into `/var/lib/rancher/k3s/data/cni`; per-pod `ips` means one StatefulSet per shard, or a generated annotation |
| Multus + macvlan | Same, `"type":"macvlan"` | Each pod has its own MAC | Proxmox's VM firewall `macfilter` defaults to on ([Proxmox](https://pve.proxmox.com/wiki/Firewall)) and drops foreign MACs wherever the NIC firewall is enabled; also one bridge FDB entry per pod. A NIC cannot carry ipvlan and macvlan together ([CNI ipvlan](https://www.cni.dev/plugins/current/main/ipvlan/)) |
| whereabouts IPAM | Cluster-wide allocator from a range | Fits one address per pod | One address per range per attachment. For a ≤ /64 range, "only the first /65 range is addressable". "A hard system crash on a node might leave behind stranded IP allocations" ([whereabouts](https://github.com/k8snetworkplumbingwg/whereabouts)). A block per pod needs static IPAM |
| `hostNetwork` + addresses on `ens18` | Init container: `ip -6 addr add … dev ens18 nodad noprefixroute` | Nothing to install; already proven on Athena | `NET_ADMIN` on the host network; addresses leak when a pod dies without cleanup; host netns clutter |
| `proxy_ndp` / ndppd on nodes, pods routed over veth | Node answers NDP for pod addresses | No extra MACs; flannel untouched | A second IPv6 data path beside an IPv4-only CNI, plus a per-node daemon. More moving parts than ipvlan for the same result |

The kernel doc lists ipvlan for exactly these conditions: when the switch "allows only one mac
per port", and when virtual devices would "exceed the mac capacity and puts the NIC in
promiscuous mode". "IPvlan uses the mac-address of the master-device", and L2 slaves still send
and receive multicast, which NDP needs ([kernel ipvlan](https://docs.kernel.org/networking/ipvlan.html)).
Two consequences to check in a one-pod spike:

- A pod cannot reach its own node over the ipvlan link. That doesn't matter here: cluster
  traffic stays on flannel's `eth0`.
- The pod needs an IPv6 default route on `net1`. Add a static route to `fe80::<router>` in the
  NAD, or let the pod accept the router's RA. With an IPv4-only CNI, `net1` is the pod's only
  IPv6 path.

Static IPAM accepts per-pod addresses through the `ips` capability
([CNI static](https://www.cni.dev/plugins/current/ipam/static/)). The Multus network spec v1.3
§4.1.2.1.3 requires the `ips` key of the annotation to be passed to the plugin as
`runtimeConfig.ips`, and the whole attachment to fail if no plugin declares that capability
([spec PDF](https://github.com/k8snetworkplumbingwg/multi-net-spec/tree/master/v1.3)).

**Neighbour caches.** The router has to hold one entry for every source address in active use:
Athena's 32, every home device, and the shards' blocks. Its limit is not visible from here. For
scale, Linux's defaults are `gc_thresh3` = 1,024 ("Maximum number of non-PERMANENT neighbor
entries allowed") and `gc_thresh2` = 512, above which entries older than 5 s are purged
([ip-sysctl](https://docs.kernel.org/networking/ip-sysctl.html)). Overflowing it can break IPv6
for unrelated devices on the LAN, so keep the total well under 512 until the ramp test says
otherwise. On our side, a pod's netns neighbour table holds only the router. A node's own extra
addresses are not neighbour entries either, so the nodes' `gc_thresh` values do not matter.

### 5. Whole-map scale

| What breaks | Why | Fix |
| --- | --- | --- |
| Ownership | `source.region` is one rectangle, and activity is far from uniform, so quadrants balance badly | Own a contiguous Morton-code range `[lo, hi)` of the 22-bit interleave of `(x, y)`. Choose boundaries from learned load (rate + frontier probes) and snap them to multiples of 4ᵐ |
| Timelapse pages across shards | A level-*n* pyramid page covers an aligned 2ⁿ×2ⁿ block, which is one contiguous Morton range of 4ⁿ codes | With boundaries snapped to 4⁶, every page at levels 0–6 lies in one shard. Only levels 7–11 (256 + 64 + 16 + 4 + 1 = 341 pages) merge, built from the shards' level-6 pages, and at most *S* − 1 pages per level straddle a boundary |
| One store per process | `wpa-store` locks its root for one writer, so each shard keeps its own journal and objects | The encoder reads *S* journals, merged by `seen_ms`. Snapped boundaries keep each level-≤ 6 page to one journal |
| Activity prior | `TemporalModel::expected_rate` divides a band's changes by `TILES_PER_REGION`, the whole 64 × 2,048-tile band. A process that owns part of a band sees only that part's changes, so its per-tile prior shrinks by that fraction. This already affects `source.region` runs | Divide by the band's tiles in this process's working set |
| Checkpoint peaks | Export clones all tile state: +28 % RSS, and 185–218 MB written every 5 min for a full canvas | Fine at 2 shards. Size the limit to the peak. On Longhorn, the write is replicated |
| Journal growth | About 185 B per revision line: one full painted keyframe was 773 MB | Out of scope here. It bounds the PVC size |
| Rebalancing | Moving a boundary moves tiles' learned state between shards | `SavedTile` is keyed by tile index, so an offline split or merge of two `learned.bin` files is mechanical. Rebalance rarely |

## Reproduce

```sh
cd tools/wplace-archive && cargo build --release -p wplace-archive -p wpa-mock
# working set: label, loop, region side, painted, lanes, per-lane rate, global rate, stop_after
docs/research/k8s-egress/run.sh ws-2048-p1 loop 2048 1 1 1 1000000 capture
# lanes × rate, in the IPv6 sandbox, 40 ms from the mock
LAT=40ms docs/research/k8s-egress/run.sh lanes-256-6144 lanes 512 1 256 24 6144 40s
```

The pod figures come from `/proc/*/comm`, `VmRSS`, `smaps_rollup` `Pss` and each sandbox's cgroup
`memory.current`, read on the nodes through a Longhorn instance-manager's `/host` mount.
