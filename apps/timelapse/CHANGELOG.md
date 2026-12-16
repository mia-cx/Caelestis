# @caelestis/timelapse

## 0.1.0

### Minor Changes

- 046a5ac: Watch the archived Wplace canvas change at archive.caelest.is: fly anywhere, scrub through time, and export a clip.
- 8cc65d7: Show a pixel-art throbber while the player starts and while the map loads.
- bf0f903: The timelapse now plays in browsers with WebGL2 when WebGPU is unavailable.

### Patch Changes

- 00ec2ec: The timelapse holds about half as much memory on phones.
- ff23d19: The timelapse reserves graphics memory for the screen it plays on, so phones keep less of it.
- deb5f29: Zooming into the timelapse takes fewer requests for pages with frequent updates.
- 035f9af: Zoomed-out views load faster in browsers that decode WebP natively.
- 40e0d6b: The timelapse opens faster, and its "Loading…" badge clears as soon as the view is drawn.
- 1f48cae: The most zoomed-in pages load faster.
- 054dfa8: The timeline's activity graph counts changes per quarter hour, so the manifest the player fetches every minute holds a fifteenth as many activity counts.
- 0d5f541: Play is one button whose arrow points the way it plays, with a Reverse toggle beside it.
- 4317dfb: Space plays the timelapse forward and Shift+Space backward; pressing either again pauses.
- 2eb9f1a: On a phone held upright, the timeline gets the bar's full width, with the time above it and the play buttons centred below.
- ba69903: Panning the timelapse shows blurred art at once instead of flat blocks, and zooming in on the pointer sharpens sooner.
- 5426b49: The timelapse player downloads a third smaller, and plays as fast on WebGL2 as on WebGPU.
- 397bc3b: The timelapse loads the world view sooner when the CDN first fetches a new pack.
