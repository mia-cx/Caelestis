//! Writes the card the timelapse's Worker serves when it can't draw a view
//! (apps/timelapse/static/card-fallback.webp):
//!
//!   cargo run -p wpa-card --example fallback -- ../../apps/timelapse/static/card-fallback.webp

fn main() -> anyhow::Result<()> {
    let out = std::env::args().nth(1).ok_or_else(|| anyhow::anyhow!("usage: fallback out.webp"))?;
    let band = wpa_card::Band { title: "Wplace timelapse", line: "archive.caelest.is" };
    std::fs::write(out, wpa_card::fallback(&band)?)?;
    Ok(())
}
