/**
 * The Caelestis mark: the 16x16 pixel-art moon from `brand/logo/caelestis-16.png`, inlined so the
 * elements bundle carries it without an asset pipeline. Draw it at a whole multiple of 16 CSS px
 * with `image-rendering: pixelated` so every art pixel stays square.
 */
export const CAELESTIS_LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA+klEQVR42pVTMY7DIBAcJ9fcT2hoTBEhGUUUeYIbuqtOcpOWl/AIP+Kuse6apIGGv6QgFcjrYNmZalk0y87s0mAFQuq0zN3/f5tlrlkjXs4nGGPI3TAMAIBpmppqASF1upxPaNuWEPu+RwgBnHMAgFKqFPnYIjPGoJTCJoTUyXufvPcpw3ufuq5Lu8jWWkLcSy4SjDEIIRDD5mat4ZCDGCNijABQzNqDw9Kwd8hEAmMMAIiMtzvI4JzDOYddE9gaY22lq6sspE63vx8igXOOEAK+vq+E9Hl81CckpE7jOJbXczw/W2vJfrxUyZfOuTLWbPLmZ6oVmqPW9hNOl6uChJOE3QAAAABJRU5ErkJggg=='

/** The art's own size; scale the mark by whole multiples of it. */
export const CAELESTIS_LOGO_PX = 16
