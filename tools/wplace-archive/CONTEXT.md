# Wplace archive

The archive captures the Wplace canvas tile by tile, encodes the captures into a timelapse, and
counts where and how the canvas changes.

## Language

### The archive

**Archive**:
The one timelapse of the whole canvas, published to one destination, whatever number of shards capture it.
_Avoid_: root, merged timelapse

**Shard**:
One of the archivers the canvas is split between, to spread the downloading; it encodes its own tiles' levels 0 to 6.
_Avoid_: partition, region

**Archive end**:
The newest moment the archive shows: the earliest of the shards' ends, the same for every level and every tile.
_Avoid_: latest, now

**Watch**:
How often to check which tiles, at least, between two times. It begins and ends by itself, and its tiles then go back to the pace the archiver learned for them.
_Avoid_: event (a change inside a segment; also a Wplace event, on the museum's map), boost, schedule

### Counting change

**Change**:
A capture of a tile that differs from the tile's previous capture. A tile's first sighting is not one.
_Avoid_: revision (for the count), edit

**Pixel change**:
A pixel whose colour differs between two consecutive captures of its tile. Two changes between captures count as one.
_Avoid_: placement, paint

**Overpaint**:
A pixel change to a pixel that already changed earlier the same UTC day.
_Avoid_: repaint, conflict, griefing

**Overpaint share**:
Overpaints over pixel changes, for one area over one window: how much of the painting there repaints the day's own work.
_Avoid_: contention rate, conflict ratio

**Area**:
A square of 2ⁿ×2ⁿ tiles at trend level n, the unit the trend dataset counts by; level 0 areas are single tiles.
_Avoid_: region, cell

**Window**:
The span of time a heatmap counts, ending at the playback time.
_Avoid_: range, period (a period is a fixed UTC hour, day, ISO week, month or year of the trend dataset)

**Hourly period**:
A UTC hour of the trend dataset: changes only, per area, kept for the last 31 days, so a timeline can count the areas in view hour by hour.
_Avoid_: bucket (the manifest's activity buckets are per minute and cover the whole canvas)

### Heatmaps

**Activity heatmap**:
Where the canvas changes most in a window: changes per tile by area, or pixel changes per pixel when zoomed in.
_Avoid_: hotspot map

**Contested heatmap**:
Where painting repaints itself in a window: the overpaint share by area, or overpaints per pixel when zoomed in.
_Avoid_: conflict map, war map

### Leaderboards

**Region**:
Wplace's own unit for local leaderboards: 4×4 tiles, numbered row-major across the canvas.
_Avoid_: area (any power-of-two square), shard

**Closing sweep**:
The recording of every region painted that UTC day, timed to finish just before the daily reset.

**Gap**:
A leaderboard that was due and has no answer, recorded with the reason.

### Alliances

**Headquarters**:
The one place on the map an alliance claims, with a canvas of its own beside Wplace's.
_Avoid_: base, HQ (outside code)

**Pin**:
A headquarters as the map shows it: whose it is, where, and the alliance's name and picture.
