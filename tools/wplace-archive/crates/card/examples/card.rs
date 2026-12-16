//! Renders a card from a live destination, timing the CPU work apart from the fetching:
//!
//!   cargo run --release -p wpa-card --example card -- out.png [LAT LNG ZOOM [T_MS]]
//!
//! from `https://cdn.caelest.is` (or `$CDN`). Without a place it fits the whole timelapse.
//! `BAND=0` draws the art alone.

use std::time::{Duration, Instant};

use wpa_card::{Band, Card};
use wpa_view::Place;

fn get(url: &str, range: Option<(u64, u64)>) -> anyhow::Result<Vec<u8>> {
    let mut request = ureq::get(url);
    if let Some((from, len)) = range {
        request = request.header("Range", format!("bytes={from}-{}", from + len - 1));
    }
    Ok(request.call()?.body_mut().with_config().limit(1 << 30).read_to_vec()?)
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let out = args.first().ok_or_else(|| anyhow::anyhow!("usage: card out.png [LAT LNG ZOOM [T_MS]]"))?;
    let numbers: Vec<f64> = args[1..].iter().map(|a| a.parse()).collect::<Result<_, _>>()?;
    let place = (numbers.len() >= 3).then(|| Place { lat: numbers[0], lng: numbers[1], zoom: numbers[2] });
    let t = numbers.get(3).map(|&t| t as u64);
    let base = std::env::var("CDN").unwrap_or_else(|_| "https://cdn.caelest.is".into());

    let (mut cpu, mut fetching, mut requests, mut bytes) = (Duration::ZERO, Duration::ZERO, 1, 0);
    let started = Instant::now();
    let manifest = get(&format!("{base}/manifest.json"), None)?;
    fetching += started.elapsed();
    let clock = Instant::now();
    let mut card = Card::new(&manifest, place, t)?;
    cpu += clock.elapsed();
    loop {
        let wants = card.wants();
        if wants.is_empty() {
            break;
        }
        for at in wants {
            let clock = Instant::now();
            let data = get(&format!("{base}/packs/{}.pack", at.pack), Some((at.offset, at.len)))?;
            fetching += clock.elapsed();
            (requests, bytes) = (requests + 1, bytes + data.len());
            let clock = Instant::now();
            card.feed(at.pack, at.offset, &data)?;
            cpu += clock.elapsed();
        }
    }
    let clock = Instant::now();
    // `BAND=0` leaves the band out, to compare the art with the player's own render.
    let band = Band { title: "Wplace timelapse", line: "archive.caelest.is" };
    let png = card.render((std::env::var("BAND").as_deref() != Ok("0")).then_some(&band))?;
    let render = clock.elapsed();
    std::fs::write(out, &png)?;
    println!(
        "t {}  cpu {:.1} ms (drawing and encoding {:.1} ms)  fetching {:.0} ms in {requests} requests, {:.1} MB  png {:.0} KB",
        card.t(),
        (cpu + render).as_secs_f64() * 1e3,
        render.as_secs_f64() * 1e3,
        fetching.as_secs_f64() * 1e3,
        bytes as f64 / 1e6,
        png.len() as f64 / 1e3,
    );
    Ok(())
}
