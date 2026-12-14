//! Build N reqwest clients bound to distinct source addresses, as wpa-fetch does per lane, and
//! print the RSS they add. Build it as a scratch crate with reqwest 0.12 (rustls-tls), then run
//! it with N = 1, 32, 256.
use std::net::{IpAddr, Ipv6Addr};
fn rss_kib() -> u64 {
    let s = std::fs::read_to_string("/proc/self/status").unwrap();
    s.lines().find(|l| l.starts_with("VmRSS")).unwrap().split_whitespace().nth(1).unwrap().parse().unwrap()
}
fn main() {
    let n: u128 = std::env::args().nth(1).unwrap().parse().unwrap();
    let before = rss_kib();
    let clients: Vec<_> = (1..=n)
        .map(|i| {
            let ip = IpAddr::V6(Ipv6Addr::from(0xfd77_0a4c_u128 << 96 | i));
            reqwest::Client::builder().local_address(ip).build().unwrap()
        })
        .collect();
    let after = rss_kib();
    println!("clients={n} before_kib={before} after_kib={after} per_client_kib={:.1}", (after - before) as f64 / n as f64);
    drop(clients);
}
