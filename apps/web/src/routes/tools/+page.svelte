<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { TOOL_GROUPS } from '#lib/tools.js'

  /** Where a tool lives, shown on tools hosted elsewhere. */
  const host = (href: string): string | null => (href.startsWith('/') ? null : new URL(href).host)
</script>

<Seo
  title="Wplace tools · Caelestis"
  description="Wplace tools that need no extension: rewind the map, make templates, download the palette, and work out finish times and levels."
  path="/tools/"
/>

<article class="mx-auto flex max-w-[60rem] flex-col gap-12 px-4 py-12 sm:px-8">
  <div class="flex flex-col gap-6">
    <h1 class="text-xl">Tools</h1>
    <p class="max-w-[48rem] text-muted">None of these need the extension. All but Aseprite run in your browser, with no account.</p>
  </div>

  {#each TOOL_GROUPS as group (group.heading)}
    <section class="flex flex-col gap-6">
      <h2 class="text-lg">{group.heading}</h2>
      <ul class="grid gap-4 sm:grid-cols-2">
        {#each group.tools as tool (tool.href)}
          {@const elsewhere = host(tool.href)}
          <li class="flex">
            <a
              href={tool.href}
              class="panel flex flex-1 flex-col gap-3 p-6 no-underline hover:bg-[color-mix(in_oklab,var(--surface)_85%,var(--text))]"
            >
              <span class="text-lg">{tool.name}</span>
              <span class="text-muted">{tool.blurb}</span>
              {#if elsewhere}
                <span class="mt-auto text-accent">{elsewhere}</span>
              {/if}
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</article>
