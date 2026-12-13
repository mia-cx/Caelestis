# Wplace archive

The archive captures the Wplace canvas tile by tile, encodes the captures into a timelapse, and
counts where and how the canvas changes.

## Language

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
_Avoid_: range, period (a period is a fixed UTC day, ISO week, month or year of the trend dataset)

### Heatmaps

**Activity heatmap**:
Where the canvas changes most in a window: changes per tile by area, or pixel changes per pixel when zoomed in.
_Avoid_: hotspot map

**Contested heatmap**:
Where painting repaints itself in a window: the overpaint share by area, or overpaints per pixel when zoomed in.
_Avoid_: conflict map, war map
