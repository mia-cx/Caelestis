<script lang="ts">
  /** A country's flag from the flag sheet, 4 wide to 3 tall. */
  import { CODES, FLAG_COLUMNS } from './countries.ts'
  import sheet from './flags.webp'

  type Props = { country: number; width: number; name?: string }
  let { country, width, name }: Props = $props()

  const rows = Math.ceil(CODES.length / 2 / FLAG_COLUMNS)
  const height = $derived((width * 3) / 4)
  const column = $derived((country - 1) % FLAG_COLUMNS)
  const row = $derived(Math.floor((country - 1) / FLAG_COLUMNS))
</script>

{#if country >= 1 && country <= CODES.length / 2}
  <span
    role={name ? 'img' : undefined}
    aria-label={name}
    aria-hidden={!name}
    title={name}
    style:width={`${width}px`}
    style:height={`${height}px`}
    style:background-image={`url(${sheet})`}
    style:background-size={`${FLAG_COLUMNS * width}px ${rows * height}px`}
    style:background-position={`${-column * width}px ${-row * height}px`}
  ></span>
{/if}

<style>
  span {
    display: block;
    flex: none;
    /* White flags keep their edge on a light panel. */
    box-shadow: 0 0 0 1px var(--border);
  }
</style>
