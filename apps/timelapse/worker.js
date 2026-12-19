import player from './.svelte-kit/cloudflare/_worker.js'

// SvelteKit's adapter serves assets and prerendered pages before hooks.server.ts.
export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.hostname === 'www.wplace.museum') {
      url.hostname = 'wplace.museum'
      url.protocol = 'https:'
      return Response.redirect(url.href, 301)
    }
    return player.fetch(request, env, ctx)
  },
}
