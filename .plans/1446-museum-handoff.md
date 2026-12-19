# Keep artwork visible between recordings

- [x] Reproduce the blank frame with delayed archive requests.
- [x] Keep the current image and its credit until the incoming recording can draw.
- [x] Check both directions, including reversing a seek during loading.

Chromium showed the same Brussels artwork pixel for pixel during delayed loads in both directions at 1080 × 900. A 390 × 844 forward seek also kept the artwork. Both recordings matched their original images once loading finished.
