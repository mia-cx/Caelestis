//! Renders a card from a live destination, timing the CPU work apart from the fetching:
//!
//!   cargo run --release -p wpa-card --example card -- out.webp [LAT LNG ZOOM [T | START END SPEED]]
//!
//! from `https://cdn.caelest.is` (or `$CDN`), and its older history at `eralyon/` for moments
//! before it starts, as the Worker reads them. Times are Unix milliseconds, and `SPEED` archive
//! milliseconds a second. Without a place it fits the whole timelapse. With `$FLASH` set, what
//! changes flashes.

use std::time::{Duration, Instant};

use wpa_card::{Card, Shown};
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
    let out = args.first().ok_or_else(|| anyhow::anyhow!("usage: card out.webp [LAT LNG ZOOM [T | START END SPEED]]"))?;
    let numbers: Vec<f64> = args[1..].iter().map(|a| a.parse()).collect::<Result<_, _>>()?;
    let place = (numbers.len() >= 3).then(|| Place { lat: numbers[0], lng: numbers[1], zoom: numbers[2] });
    let shown = match numbers.get(3..) {
        Some(&[start, end, speed]) => Shown::Span { start: start as u64, end: end as u64, speed },
        Some(&[t]) => Shown::At(Some(t as u64)),
        _ => Shown::At(None),
    };
    let base = std::env::var("CDN").unwrap_or_else(|_| "https://cdn.caelest.is".into());

    let (mut cpu, mut fetching, mut requests, mut bytes) = (Duration::ZERO, Duration::ZERO, 1, 0);
    let started = Instant::now();
    let live = get(&format!("{base}/manifest.json"), None)?;
    let live_start = serde_json::from_slice::<serde_json::Value>(&live)?["start_ms"].as_u64().unwrap_or(0);
    let earliest = match shown {
        Shown::At(t) => t,
        Shown::Span { start, .. } => Some(start),
    };
    let mut bases = vec![base.clone()];
    let mut manifests = vec![live];
    if earliest.is_some_and(|t| t < live_start) {
        bases.insert(0, format!("{base}/eralyon"));
        manifests.insert(0, get(&format!("{base}/eralyon/manifest.json"), None)?);
        requests += 1;
    }
    fetching += started.elapsed();
    let clock = Instant::now();
    let manifests: Vec<&[u8]> = manifests.iter().map(Vec::as_slice).collect();
    let mut card = Card::new(&manifests, place, shown)?.with_flash(std::env::var_os("FLASH").is_some());
    cpu += clock.elapsed();
    let mut render = Duration::ZERO;
    let image = loop {
        let wants = card.wants();
        if wants.is_empty() {
            let clock = Instant::now();
            let image = card.render()?;
            render += clock.elapsed();
            match image {
                Some(image) => break image,
                None => continue,
            }
        }
        for want in wants {
            let (base, at) = (&bases[want.source], want.at);
            let clock = Instant::now();
            let data = get(&format!("{base}/packs/{}.pack", at.pack), Some((at.offset, at.len)))?;
            fetching += clock.elapsed();
            (requests, bytes) = (requests + 1, bytes + data.len());
            let clock = Instant::now();
            card.feed(want.source, at.pack, at.offset, &data)?;
            cpu += clock.elapsed();
        }
    };
    std::fs::write(out, &image)?;
    // What a viewer gets: the frames the file holds, and how long they loop.
    let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&image))?;
    let (written, loop_ms) = if decoder.is_animated() {
        let mut buffer = vec![0; decoder.output_buffer_size().unwrap_or_default()];
        let durations: Vec<u32> = (0..decoder.num_frames()).map(|_| decoder.read_frame(&mut buffer)).collect::<Result<_, _>>()?;
        (durations.len(), durations.iter().sum())
    } else {
        (1, 0)
    };
    let (width, height) = decoder.dimensions();
    println!(
        "{width}x{height}  t {}  frames {} ({written} in the file, looping {loop_ms} ms)  cpu {:.1} ms (drawing and encoding {:.1} ms)  fetching {:.0} ms in {requests} requests, {:.1} MB  webp {:.0} KB",
        card.t(),
        card.frames(),
        (cpu + render).as_secs_f64() * 1e3,
        render.as_secs_f64() * 1e3,
        fetching.as_secs_f64() * 1e3,
        bytes as f64 / 1e6,
        image.len() as f64 / 1e3,
    );
    Ok(())
}
