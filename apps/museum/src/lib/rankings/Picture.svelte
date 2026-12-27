<script lang="ts">
  /** A player's or alliance's picture, or while it has none, or it fails to load, the pattern
   * Wplace draws from the same seed. */
  import { minidenticon } from 'minidenticons'

  type Props = {
    src: string | undefined
    seed: string
    /** Its side in CSS pixels. */
    size: number
    /** Keeps a picture drawn smaller than it shows sharp. */
    pixelated?: boolean
    lazy?: boolean
  }
  let { src, seed, size, pixelated = false, lazy = false }: Props = $props()

  let broken = $state<string>()
  const drawn = $derived(
    src && src !== broken
      ? src
      : `data:image/svg+xml,${encodeURIComponent(minidenticon(seed, 95, 45))}`,
  )
</script>

<img
  src={drawn}
  alt=""
  width={size}
  height={size}
  decoding="async"
  loading={lazy ? 'lazy' : 'eager'}
  draggable="false"
  class:pixelated
  onerror={() => (broken = src)}
/>

<style>
  img {
    display: block;
    flex: none;
    background: var(--raised);
    object-fit: cover;
  }
  .pixelated {
    image-rendering: pixelated;
  }
</style>
