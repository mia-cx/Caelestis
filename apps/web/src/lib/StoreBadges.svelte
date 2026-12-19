<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { STORES } from '#lib/site.js'

  let { class: className = '' }: { class?: string } = $props()
</script>

<!--
  The stores' official badges, at the 60px height Mozilla's badge is drawn for, and 48px on narrow
  screens so both fit on one row.
-->
<div class="flex flex-wrap items-center gap-4 {className}">
  <a href={STORES.chrome} class="no-underline">
    <img
      src="/badge-chrome-web-store.png"
      alt={m.badge_chrome()}
      width="198"
      height="60"
      class="h-12 w-auto lg:h-15"
    />
  </a>
  <a href={STORES.firefox} class="no-underline">
    <img
      src="/badge-firefox-add-ons.svg"
      alt={m.badge_firefox()}
      width="172"
      height="60"
      class="h-12 w-auto lg:h-15"
    />
  </a>
</div>
