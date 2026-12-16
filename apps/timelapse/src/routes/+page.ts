// The player draws on a canvas, so there is nothing to render on the server. The Worker
// serves the shell, so each link's preview tags name its own view (src/hooks.server.ts).
export const ssr = false
