<script lang="ts">
  import '../app.css'
  import { page } from '$app/state'
  import { ARCHIVE_PATH, DASHBOARD_PATH, DISCORD_URL, DOCS_PATH, GITHUB_URL } from '#lib/site.js'

  let { children } = $props()
  // The homepage's first slide fills the screen, so the header lies over it.
  const overlay = $derived(page.route.id === '/')
</script>

<!-- Header and footer keep the page gutter; main runs edge to edge so the story canvas can. -->
<div class="relative flex min-h-dvh flex-col">
  <header
    class="mx-auto flex min-h-18 w-full max-w-[90rem] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-8 {overlay
      ? 'absolute inset-x-0 top-0 z-10'
      : ''}"
  >
    <a href="/" class="flex items-center gap-3 text-lg no-underline sm:text-xl">
      <img src="/logo.png" alt="" width="26" height="32" class="[image-rendering:pixelated]" />
      Caelestis
    </a>
    <nav aria-label="Site" class="[&_a]:no-underline [&_a:hover]:underline">
      <ul class="flex flex-wrap gap-x-6 gap-y-2">
        <li><a href={ARCHIVE_PATH}>Archive</a></li>
        <li><a href={DOCS_PATH}>Docs</a></li>
        <li><a href="/tools/">Tools</a></li>
        <li><a href={DASHBOARD_PATH}>Demo</a></li>
        <li><a href={GITHUB_URL}>GitHub</a></li>
      </ul>
    </nav>
  </header>

  <main class="flex-1">
    {@render children()}
  </main>

  <footer
    class="mx-auto mt-24 flex w-full max-w-[90rem] flex-col gap-6 px-4 sm:px-8"
  >
    <div
      class="flex flex-col gap-6 border-t-[length:var(--ui-px)] border-rule py-8 text-muted sm:flex-row sm:items-start sm:justify-between"
    >
      <p class="max-w-[36rem]">Caelestis is a community project. Wplace does not make or endorse it.</p>
      <nav aria-label="Project">
        <ul class="flex flex-wrap gap-x-6 gap-y-2">
          <li><a href={ARCHIVE_PATH}>Archive</a></li>
          <li><a href={DOCS_PATH}>Docs</a></li>
          <li><a href="/about/">About</a></li>
          <li><a href="/tools/">Wplace tools</a></li>
          <li><a href="/compare/">Wplace overlays compared</a></li>
          <li><a href="/safe/">Safety</a></li>
          <li><a href="/legal/privacy/">Privacy</a></li>
          <li><a href={GITHUB_URL}>GitHub</a></li>
          <li><a href={DISCORD_URL}>Discord</a></li>
        </ul>
      </nav>
    </div>
  </footer>
</div>
