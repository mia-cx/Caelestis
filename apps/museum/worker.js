import player from './.svelte-kit/cloudflare/_worker.js'

export { Watches } from './src/lib/server/watch-object.ts'

// SvelteKit's adapter serves assets and prerendered pages before hooks.server.ts.
export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.hostname === 'www.wplace.museum') {
      url.hostname = 'wplace.museum'
      url.protocol = 'https:'
      return Response.redirect(url.href, 301)
    }
    // The adapter only recognises the extensionless paths. Keep Cloudflare's redirects
    // for links to the prerendered HTML files, including their replay queries.
    if (url.pathname === '/embed.html' || url.pathname === '/about.html') {
      return env.ASSETS.fetch(request)
    }
    return player.fetch(request, env, ctx)
  },
}
