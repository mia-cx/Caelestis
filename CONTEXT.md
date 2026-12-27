# Caelestis

Caelestis adds templates and painting tools to Wplace. This glossary names the things painters and contributors talk about.

## Markers

**Marker**:
A shape Caelestis draws on a canvas pixel to show something about it. Every marker has a kind and a marker style.
_Avoid_: Indicator, dot, stamp

**Marker style**:
How one kind of marker looks: its shape and that shape's lengths, its corners, rotation, offset, opacity, outline, the units it is measured in, and its colour. Every kind takes the same style.
_Avoid_: Pixel style (for the general case), marker settings

**Art pixel**:
A length of one canvas pixel. A marker measured in art pixels grows as the map zooms in.
_Avoid_: Canvas unit, scale with zoom

**Screen pixel**:
A length of one CSS pixel on screen. A marker measured in screen pixels is the same size at any zoom.
_Avoid_: Fixed size

**Sprite**:
A marker shape made from an image a painter chooses, kept in greyscale and tinted with the marker's colour.
_Avoid_: Custom shape, icon

**Template marker**:
The marker for each pixel a template asks for, drawn in that pixel's template colour. It is what shows a template on the map.
_Avoid_: Overlay pixel, template pixel (for the drawn shape)

**Mismatch marker**:
The marker for a pixel that differs from what its template asks for.
_Avoid_: Error marker, wrong-pixel marker

**Target marker**:
The marker for a pixel that still needs the colour selected in Wplace's paint drawer.
_Avoid_: Selected colour marker

**Overflow marker**:
The marker for a drafted pixel that lands outside every template, or on a pixel that is already correct.
_Avoid_: Waste marker, out-of-bounds marker

**Draft**:
A pixel placed in Wplace's paint mode and not yet submitted.
_Avoid_: Pending pixel, queued pixel

## Layout

**Layout**:
One saved arrangement of every control and widget on screen: where each sits, its size, and whether it shows. A painter can keep any number of layouts.
_Avoid_: Workspace, preset, theme

**Active layout**:
The one layout on screen, picked in edit layout.

**Stage**:
A screen or panel that has its own docks: the map, Wplace's profile panel, or an alliance editor. A layout covers every stage.
_Avoid_: Surface (a template's world map or alliance canvas), space (v2 Spaces), canvas

**Default layout**:
The layout every painter starts with, and the one Reset returns to.
_Avoid_: Stock layout

**Edit layout**:
The mode where the docks show, so a painter can move, resize, hide, and reorder controls and widgets. Controls and widgets still respond to a click, so menus open; the rest of the interface doesn't respond.
_Avoid_: Edit mode, customise mode

**Dock**:
One placement area at a screen corner or edge centre, such as the top-right dock or the bottom-centre dock. An edge-centre dock moves aside when the corner docks beside it fill up.
_Avoid_: Anchor, region, slot, zone

**Row**:
One layer of a dock. The charge countdown above the paint button sits in the bottom-centre dock's second row.
_Avoid_: Layer, tier

**Floating**:
Placement anywhere outside a dock.

**Overflow menu**:
The menu a dock opens for items that don't fit in it, with its arrow pointing away from the dock's edge.

**Control**:
An item on screen that does something when interacted with, like a rail button. Wplace's own buttons are controls too.
_Avoid_: Button (for the general case)

**Group**:
Two or more controls behind one button, which opens them beside it. A group sits in a layout as a control does, and holds no widget or other group.
_Avoid_: Folder, stack, menu

**Widget**:
An item on screen that shows information, like the charge countdown. Pressing one acts on what it shows, if anything: the charge countdown adds the moment charges are full to a calendar.

**Size**:
Small, medium, or large. Small matches Wplace's zoom buttons, medium its rail buttons, and large its profile button.

**Locked**:
A control or widget that can't move while it is locked, like the paint button and palette while painting.

**Hidden**:
A control or widget that is in the layout but not on screen. Its feature keeps running, so its shortcut still works.

**Guide**:
The two steps a new painter sees on their first run: the moon is Caelestis, then what each button does and that every one can be arranged. It opens again from Settings.
_Avoid_: Tour, onboarding, tutorial, walkthrough

## Friends

**Friend**:
A Wplace player a painter saved, with a note and tags. Wplace's pixel card shows them on every pixel that player painted last.
_Avoid_: Contact, bookmark, buddy

**Last pixel**:
Where a friend in the painter's own alliance last painted, when they share it with their alliance.
_Avoid_: Location, last seen

## Progress

**Pace**:
How many pixels a template gains per hour, averaged over the pace window a painter picks beside its progress graph.
_Avoid_: Speed, velocity

**Estimated finish**:
The moment a template's pace, carried forward, makes every pixel correct. Only server templates have one, because only servers keep progress history.
_Avoid_: ETA, deadline

**Finish calendar**:
A month calendar of server templates, each on the day it finished or its estimated finish.
_Avoid_: Completion calendar, ETA calendar

## Features

**Feature**:
Something Caelestis does that a painter can switch on or off on Settings' Features page, such as tile borders or the charge countdown. A feature switched off does nothing at all: its controls and widgets leave the screen and the hidden tray, and its shortcuts do nothing, until it is switched on again.
_Avoid_: Module, plugin, toggle
