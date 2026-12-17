# Switch between Wplace and the archive

## Acceptance criteria

- Both archive hosts open the same map links. Replacing `live` in a Wplace URL with `caelest.is` is enough.
- The same control sits above Settings on Wplace and above playback in the full archive.
- Switching keeps the view and other query parameters. The iframe stays playback-only.

## TODOs

- [x] Allow the mirror origins to read the archive and confirm range requests work.
- [x] Add both Worker routes and the archive control.
- [x] Add a movable userscript button that follows the live camera.
- [x] Check the two directions on desktop and phone, including a pan and an older layout.

## Validation

Chromium followed both buttons at 1440 and 390 px. The Wplace test intercepted the request to the unreleased mirror. After a pan, Wplace still had its original URL and the archive had a new shallow URL. Each button carried the new centre, zoom, time and street setting. The saved layout test kept the painter's controls in order.
