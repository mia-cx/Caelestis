// As the map's own page: the player draws on a canvas, so there is nothing to render on the
// server. The Worker serves the shell to Mia alone (src/hooks.server.ts).
export const ssr = false
