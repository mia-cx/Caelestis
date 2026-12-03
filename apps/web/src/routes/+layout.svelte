<script lang="ts">
  import '../app.css'
  import { DASHBOARD_PATH, DISCORD_URL, DOCS_PATH, GITHUB_URL } from '#lib/site.js'

  let { children } = $props()
</script>

<div class="mx-auto flex min-h-dvh max-w-[90rem] flex-col px-4 sm:px-8">
  <header class="flex min-h-18 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
    <a href="/" class="flex items-center gap-3 text-lg no-underline sm:text-xl">
      <img src="/logo.png" alt="" width="32" height="32" class="[image-rendering:pixelated]" />
      Caelestis
    </a>
    <nav aria-label="Site" class="[&_a]:no-underline [&_a:hover]:underline">
      <ul class="flex gap-6">
        <li><a href={DOCS_PATH}>Docs</a></li>
        <li><a href={DASHBOARD_PATH}>Dashboard</a></li>
        <li><a href={GITHUB_URL}>GitHub</a></li>
      </ul>
    </nav>
  </header>

  <main class="flex-1">
    {@render children()}
  </main>

  <footer class="mt-24 flex flex-col gap-6 border-t-[length:var(--ui-px)] border-rule py-8 text-muted sm:flex-row sm:items-start sm:justify-between">
    <p class="max-w-[36rem]">Caelestis is a community project. Wplace does not make or endorse it.</p>
    <nav aria-label="Project">
      <ul class="flex flex-wrap gap-x-6 gap-y-2">
        <li><a href={DOCS_PATH}>Docs</a></li>
        <li><a href="/legal/privacy/">Privacy</a></li>
        <li><a href={GITHUB_URL}>GitHub</a></li>
        <li><a href={DISCORD_URL}>Discord</a></li>
      </ul>
    </nav>
  </footer>
</div>
