//! **wpa-lanes** — derive IPv6 source addresses from a local prefix and hand
//! them out as paced egress lanes.
//!
//! [`AddressPool::derive`] turns a prefix into N distinct addresses, spread
//! across /64s when the prefix allows it. [`RoundRobinLanePool`] cycles through
//! them, pacing each address and the pool as a whole. No proxies.
#![allow(async_fn_in_trait)]

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr},
    pin::pin,
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use anyhow::ensure;
use ipnet::Ipv6Net;
use tokio::sync::Notify;
use tokio::time::Instant;
use wpa_contracts::{Lane, LanePool};
use wpa_ratelimit::RateLimiter;

/// Bits in an IPv6 interface identifier: the low half of the address.
const INTERFACE_ID_BITS: u8 = 64;

/// How [`AddressPool::derive`] places addresses inside a prefix.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Spread {
    /// Round-robin across the prefix's /64 subnets, so addresses land in as
    /// many distinct /64s as possible. Same as `Flat` for a /64 or narrower.
    Per64,
    /// Count up through the low host bits of the prefix's first address.
    Flat,
}

/// A fixed set of distinct IPv6 source addresses inside one prefix.
#[derive(Clone, Debug)]
pub struct AddressPool {
    addresses: Vec<Ipv6Addr>,
}

impl AddressPool {
    /// Derive `count` distinct IPv6 addresses from `prefix`.
    ///
    /// - `Flat`: `network | i` for `i` in `1..=count`, skipping the all-zero
    ///   host (the subnet-router anycast address).
    /// - `Per64`: when the prefix is wider than /64, address `i` (from 0) goes
    ///   to subnet `i % subnet_count` with interface id `i / subnet_count + 1`.
    ///   For a /64 or narrower it behaves like `Flat`.
    ///
    /// Errors when `count` is zero or the prefix has too few addresses.
    pub fn derive(prefix: Ipv6Net, count: usize, spread: Spread) -> anyhow::Result<Self> {
        ensure!(count > 0, "an address pool needs at least one address");
        // The prefix's first address: every host bit zero.
        let network = u128::from(prefix.network());
        let wide = prefix.prefix_len() < INTERFACE_ID_BITS;

        let addresses = match spread {
            Spread::Per64 if wide => per_64(network, prefix.prefix_len(), count),
            Spread::Per64 | Spread::Flat => flat(network, prefix, count)?,
        };
        Ok(Self {
            addresses: addresses.into_iter().map(Ipv6Addr::from).collect(),
        })
    }

    /// The one address this machine sends from without a prefix of its own. `::` leaves the
    /// choice to the system's routing.
    pub fn single(address: Ipv6Addr) -> Self {
        Self { addresses: vec![address] }
    }

    /// Split off the addresses from `at` on into a pool of their own, so two kinds of work
    /// can't spend, or lose to a 429, each other's budget. Errors unless both keep one.
    pub fn split_off(&mut self, at: usize) -> anyhow::Result<Self> {
        ensure!(at > 0 && at < self.addresses.len(), "both address pools need at least one address");
        Ok(Self { addresses: self.addresses.split_off(at) })
    }

    /// The derived addresses, in the order lanes hand them out.
    pub fn addresses(&self) -> &[Ipv6Addr] {
        &self.addresses
    }
}

/// `network | i` for `i` in `1..=count`. Host bits of `network` are zero, so
/// the OR is an exact add as long as `count` fits in the host bits.
fn flat(network: u128, prefix: Ipv6Net, count: usize) -> anyhow::Result<Vec<u128>> {
    let host_bits = 128 - u32::from(prefix.prefix_len());
    // Largest host value that stays inside the prefix: 2^host_bits - 1.
    let max_host = u128::MAX.checked_shr(128 - host_bits).unwrap_or(0);
    ensure!(
        count as u128 <= max_host,
        "{prefix} holds {max_host} usable addresses, {count} requested"
    );
    Ok((1..=count as u128).map(|i| network | i).collect())
}

/// Spread `count` addresses round-robin across the /64s of a prefix wider than
/// /64. Address `i` is `network | subnet << 64 | interface_id` with
/// `subnet = i % subnet_count` and `interface_id = i / subnet_count + 1`.
/// Each `i` maps to a unique (subnet, interface id) pair, so all are distinct.
fn per_64(network: u128, prefix_len: u8, count: usize) -> Vec<u128> {
    // 1..=64 subnet bits, so the count is at least 2 and at most 2^64.
    let subnet_bits = u32::from(INTERFACE_ID_BITS - prefix_len);
    let subnet_count = 1u128 << subnet_bits;
    (0..count as u128)
        .map(|i| {
            let subnet = i % subnet_count;
            // At most usize::MAX / 2 + 1, well inside the 64 interface id bits.
            let interface_id = i / subnet_count + 1;
            network | subnet << INTERFACE_ID_BITS | interface_id
        })
        .collect()
}

/// Hands out an [`AddressPool`]'s addresses round-robin, each acquire waiting
/// for both that address's budget and the pool-wide budget. Addresses held by a
/// 429 are skipped while any other address is free, and a new hold sends every
/// waiting acquire back to choose again.
pub struct RoundRobinLanePool {
    pool: AddressPool,
    next: AtomicUsize,
    limiter: RateLimiter<Ipv6Addr>,
    /// Addresses a 429 holds, and until when.
    held: Mutex<HashMap<Ipv6Addr, Instant>>,
    /// Wakes waiting acquires when an address is newly held.
    newly_held: Notify,
}

impl RoundRobinLanePool {
    /// `per_lane_rate` and `global_rate` are permits/second; every bucket
    /// starts full and holds up to `burst` permits.
    ///
    /// # Panics
    ///
    /// Panics if either rate is not positive and finite, or if `burst` is zero.
    pub fn new(pool: AddressPool, per_lane_rate: f64, global_rate: f64, burst: u32) -> Self {
        Self {
            pool,
            next: AtomicUsize::new(0),
            limiter: RateLimiter::new(per_lane_rate, global_rate, burst),
            held: Mutex::default(),
            newly_held: Notify::new(),
        }
    }

    /// The next address in turn that no 429 holds, or, when every address is held, when the
    /// first of them is released.
    fn pick(&self) -> Result<Ipv6Addr, Instant> {
        let addresses = self.pool.addresses();
        let turn = || addresses[self.next.fetch_add(1, Ordering::Relaxed) % addresses.len()];
        let mut held = self.held.lock().expect("held lanes poisoned");
        if held.is_empty() {
            return Ok(turn());
        }
        let now = Instant::now();
        held.retain(|_, until| *until > now);
        for _ in 0..addresses.len() {
            let address = turn();
            if !held.contains_key(&address) {
                return Ok(address);
            }
        }
        Err(*held.values().min().expect("every address is held"))
    }

    /// Whether a 429 holds `address` now.
    fn is_held(&self, address: Ipv6Addr) -> bool {
        let held = self.held.lock().expect("held lanes poisoned");
        held.get(&address).is_some_and(|until| *until > Instant::now())
    }
}

impl LanePool for RoundRobinLanePool {
    async fn acquire(&self) -> Lane {
        'choose: loop {
            // Registered before choosing, so a hold placed from here on can't be missed.
            let mut newly_held = pin!(self.newly_held.notified());
            let source = match self.pick() {
                Ok(address) => address,
                // Every address is held: wait for the first release, then choose again, since
                // another 429 may have extended that hold in the meantime.
                Err(released) => {
                    tokio::time::sleep_until(released).await;
                    continue;
                }
            };
            loop {
                // Waiting on the chosen address's budget is safe to abandon: a new hold wakes
                // us, and only a hold on this very address sends us back to choose again.
                tokio::select! {
                    () = self.limiter.acquire(source) => return Lane { source: IpAddr::V6(source) },
                    () = newly_held.as_mut() => {}
                }
                newly_held.set(self.newly_held.notified());
                if self.is_held(source) {
                    continue 'choose;
                }
            }
        }
    }

    /// Hold just this address. If the server limits a wider prefix, each sibling address earns
    /// its own penalty from its own 429.
    fn penalize(&self, lane: &Lane, wait: Duration) {
        if let IpAddr::V6(source) = lane.source {
            self.limiter.penalize(source, wait);
            let until = Instant::now() + wait;
            {
                let mut held = self.held.lock().expect("held lanes poisoned");
                let entry = held.entry(source).or_insert(until);
                *entry = (*entry).max(until);
            }
            self.newly_held.notify_waiters();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use tokio::time::{Instant, pause};

    fn net(s: &str) -> Ipv6Net {
        s.parse().unwrap()
    }

    /// The /64 that holds `addr`.
    fn slash_64(addr: Ipv6Addr) -> Ipv6Net {
        Ipv6Net::new(addr, 64).unwrap().trunc()
    }

    #[test]
    fn derives_exactly_count_distinct_addresses_inside_the_prefix() {
        for prefix in [
            "2001:db8::/48",
            "2001:db8:0:100::/56",
            "2001:db8::/64",
            "2001:db8::/120",
        ] {
            let prefix = net(prefix);
            for spread in [Spread::Per64, Spread::Flat] {
                let pool = AddressPool::derive(prefix, 200, spread).unwrap();
                let addresses = pool.addresses();
                assert_eq!(addresses.len(), 200, "{prefix} {spread:?}");
                assert_eq!(addresses.iter().collect::<HashSet<_>>().len(), 200);
                assert!(
                    addresses.iter().all(|a| prefix.contains(a)),
                    "{prefix} {spread:?}"
                );
            }
        }
    }

    #[test]
    fn per_64_over_a_56_fills_every_64_before_reusing_one() {
        let pool = AddressPool::derive(net("2001:db8:0:100::/56"), 300, Spread::Per64).unwrap();
        let first_256: HashSet<_> = pool.addresses()[..256]
            .iter()
            .copied()
            .map(slash_64)
            .collect();
        assert_eq!(first_256.len(), 256);
    }

    #[test]
    fn flat_stays_within_one_64() {
        let pool = AddressPool::derive(net("2001:db8::/64"), 300, Spread::Flat).unwrap();
        let subnets: HashSet<_> = pool.addresses().iter().copied().map(slash_64).collect();
        assert_eq!(subnets.len(), 1);
    }

    #[test]
    fn refuses_more_addresses_than_the_prefix_holds() {
        // A /120 has 255 non-zero host values.
        assert!(AddressPool::derive(net("2001:db8::/120"), 255, Spread::Flat).is_ok());
        assert!(AddressPool::derive(net("2001:db8::/120"), 256, Spread::Flat).is_err());
        assert!(AddressPool::derive(net("2001:db8::1/128"), 1, Spread::Per64).is_err());
        assert!(AddressPool::derive(net("2001:db8::/64"), 0, Spread::Flat).is_err());
    }

    #[tokio::test]
    async fn acquire_cycles_through_addresses_at_the_per_lane_rate() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/56"), 3, Spread::Per64).unwrap();
        let expected: Vec<IpAddr> = pool.addresses().iter().map(|&a| IpAddr::V6(a)).collect();
        // The global bucket shares the burst of 1, so each acquire after the first
        // waits 1 ms for it; that adds at most a few ms over the per-lane pacing.
        let lanes = RoundRobinLanePool::new(pool, 1.0, 1_000.0, 1);
        let start = Instant::now();

        let mut sources = Vec::new();
        for _ in 0..9 {
            sources.push(lanes.acquire().await.source);
        }

        assert_eq!(sources, expected.repeat(3));
        // One burst permit per lane, then one per lane per second: two refill rounds.
        assert!((Duration::from_secs(2)..=Duration::from_millis(2_010)).contains(&start.elapsed()));
    }

    /// A 429's wait holds the lane's address past its normal pacing.
    #[tokio::test]
    async fn a_penalized_lane_waits_out_its_retry_after() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/64"), 1, Spread::Flat).unwrap();
        let lanes = RoundRobinLanePool::new(pool, 100.0, 1_000.0, 1);
        let lane = lanes.acquire().await;
        let start = Instant::now();

        lanes.penalize(&lane, Duration::from_secs(5));
        lanes.acquire().await;

        assert!((Duration::from_secs(5)..=Duration::from_millis(5_020)).contains(&start.elapsed()));
    }

    /// While one address is held by a 429, acquires go to the others instead of waiting.
    #[tokio::test]
    async fn a_penalized_lane_is_skipped_while_another_is_free() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/64"), 2, Spread::Flat).unwrap();
        let lanes = RoundRobinLanePool::new(pool, 100.0, 1_000.0, 1);
        let held = lanes.acquire().await;
        lanes.penalize(&held, Duration::from_secs(60));
        let start = Instant::now();

        let sources = [lanes.acquire().await.source, lanes.acquire().await.source];

        assert!(sources.iter().all(|&source| source != held.source), "{sources:?}");
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    /// With every lane held, a waiter takes whichever lane is released first, even when the
    /// one that was due first gets its hold extended while it waits.
    #[tokio::test]
    async fn with_every_lane_held_a_waiter_takes_the_first_released() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/64"), 2, Spread::Flat).unwrap();
        let lanes = RoundRobinLanePool::new(pool, 100.0, 1_000.0, 1);
        let (first, second) = (lanes.acquire().await, lanes.acquire().await);
        lanes.penalize(&first, Duration::from_secs(2));
        lanes.penalize(&second, Duration::from_secs(5));
        let start = Instant::now();

        let extend = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            lanes.penalize(&first, Duration::from_secs(10));
        };
        let (lane, ()) = tokio::join!(lanes.acquire(), extend);

        assert_eq!(lane.source, second.source);
        assert!((Duration::from_secs(5)..=Duration::from_millis(5_020)).contains(&start.elapsed()));
    }

    /// Several waiters pile onto the first lane released; when it is held again, the ones
    /// still queued on it move to the next lane released instead of waiting out the new hold.
    #[tokio::test]
    async fn waiters_queued_on_a_lane_held_again_move_on() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/64"), 2, Spread::Flat).unwrap();
        let lanes = RoundRobinLanePool::new(pool, 1.0, 1_000.0, 1);
        let (first, second) = (lanes.acquire().await, lanes.acquire().await);
        lanes.penalize(&first, Duration::from_secs(2));
        lanes.penalize(&second, Duration::from_secs(5));
        let start = Instant::now();

        let hold_again = async {
            tokio::time::sleep(Duration::from_millis(2_500)).await;
            lanes.penalize(&first, Duration::from_secs(10));
        };
        let (a, b, c, ()) = tokio::join!(lanes.acquire(), lanes.acquire(), lanes.acquire(), hold_again);

        let mut sources = [a.source, b.source, c.source];
        sources.sort();
        assert_eq!(sources, [first.source, second.source, second.source]);
        assert!(start.elapsed() <= Duration::from_millis(6_020), "took {:?}", start.elapsed());
    }

    /// A hold on another lane doesn't move a waiter off its own lane, which would waste the
    /// permit it was about to get.
    #[tokio::test]
    async fn a_hold_elsewhere_leaves_a_waiter_on_its_lane() {
        pause();
        let pool = AddressPool::derive(net("2001:db8::/64"), 3, Spread::Flat).unwrap();
        let lanes = RoundRobinLanePool::new(pool, 1.0, 1_000.0, 1);
        let start = Instant::now();
        let (a, b) = (lanes.acquire().await, lanes.acquire().await);
        tokio::time::sleep(Duration::from_millis(500)).await;
        let c = lanes.acquire().await;
        assert_ne!(a.source, c.source);

        // The next turn is `a`, whose permit comes back at 1 s; `c`'s at 1.5 s.
        let hold_b = async {
            tokio::time::sleep(Duration::from_millis(400)).await;
            lanes.penalize(&b, Duration::from_secs(10));
        };
        let (lane, ()) = tokio::join!(lanes.acquire(), hold_b);

        assert_eq!(lane.source, a.source);
        assert!(start.elapsed() <= Duration::from_millis(1_020), "took {:?}", start.elapsed());
    }
}
