<script lang="ts">
  /** The small square button in a panel's heading: closes the panel, or goes back in it. */
  import type { HTMLButtonAttributes } from 'svelte/elements'

  type Props = Omit<HTMLButtonAttributes, 'class'> & {
    icon: 'close' | 'back'
    element?: HTMLButtonElement
  }
  let { icon, element = $bindable(), ...rest }: Props = $props()
</script>

<button bind:this={element} class="caelestis-bevel" {...rest}>
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path
      d={icon === 'close' ? 'M4 4l8 8M12 4l-8 8' : 'M10 3.5 5.5 8l4.5 4.5'}
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</button>

<style>
  button {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text);
    cursor: pointer;
    --caelestis-bevel-size: 28px;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-caelestis-style='classic']) button {
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
  }
  :global([data-caelestis-style='classic']) button:hover {
    background: var(--hover);
    color: var(--text);
  }
  /* A finger's worth of room around it. */
  @media (pointer: coarse) {
    button::after {
      content: '';
      position: absolute;
      inset: -8px;
    }
  }
</style>
