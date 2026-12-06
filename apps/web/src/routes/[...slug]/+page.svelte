<script lang="ts">
  // Notes wear the site's own styles (.page-prose in app.css), not a Svartz theme's.
  import { SvartzNoteContent } from '@svartz/ui/runtime'
  import Seo from '#lib/Seo.svelte'

  let { data } = $props()
</script>

<Seo title="{data.title} · Caelestis" description={data.description} path={data.pathname} />

<!-- The page's width is the container wide tables measure themselves against (.page-prose table). -->
<div class="[container-type:inline-size]">
  <article class="mx-auto flex max-w-[48rem] flex-col gap-6 px-4 py-12 sm:px-8">
    <h1 class="text-xl">{data.title}</h1>
    <div class="page-prose">
      <SvartzNoteContent pathname={data.pathname} stylesheets={data.stylesheets} />
    </div>
  </article>
</div>
