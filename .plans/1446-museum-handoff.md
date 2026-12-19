# Keep artwork visible between recordings

- [x] Reproduce the blank frame with delayed archive requests.
- [x] Keep the current image and its credit until the incoming recording can draw.
- [x] Check both directions, including reversing a seek during loading.
- [x] Check failed overview requests and views with no history.
- [x] Give the visible fallback priority over a camera flight's destination on the first frame.

Chromium showed the same Brussels artwork pixel for pixel during delayed loads in both directions at 1080 × 900. A 390 × 844 forward seek also kept the artwork. Both recordings matched their original images once loading finished.

With Chromium returning HTTP 503 for the overview index and holding three other requests, the player kept the artwork and its credit until detail arrived. A Rust fixture also verified that a permanently missing overview and empty view allow the handoff to finish.

With an empty detail manifest in local Chromium, the player cleared the artwork and credit even as the overview failed twice. A flight test with both places decoded verified that the first frame uploaded the current view and the next uploaded the destination.
