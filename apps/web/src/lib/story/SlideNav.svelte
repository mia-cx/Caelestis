<script lang="ts">
  /** Links to the slides either side, each labelled with where it goes. */
  interface Link {
    readonly href: string
    readonly label: string
  }

  let { previous, next }: { previous?: Link; next?: Link } = $props()
</script>

<!-- Narrow, a slide keeps only its way on, to leave the art room; swiping goes back. -->
<nav aria-label="Slides" class="flex flex-wrap gap-3">
  {#if previous}
    <a class="pixel-button {next ? 'max-lg:hidden' : ''}" href={previous.href}>{previous.label}</a>
  {/if}
  {#if next}
    <a class="pixel-button" href={next.href}>{next.label}</a>
  {/if}
</nav>
