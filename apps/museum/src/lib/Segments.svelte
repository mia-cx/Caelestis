<script lang="ts" module>
  /** Arrow keys move the choice through a radio group of sibling buttons, wrapping, as
   * native radios do: `pick` takes the next item and the focus follows it. */
  export function arrows<T>(event: KeyboardEvent, items: T[], index: number, pick: (item: T) => void) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (index + step + items.length) % items.length
    pick(items[next])
    const group = (event.currentTarget as HTMLElement).parentElement
    ;(group?.children[next] as HTMLElement | undefined)?.focus()
  }
</script>

<script lang="ts" generics="T extends string">
  /** A segmented control (DESIGN.md): one of a few options, as a radio group. In pixel style
   * each option is a bevelled button and the picked one is pressed in, as Wplace's are. */
  type Props = {
    options: { value: T; name: string; title?: string }[]
    value: T
    /** What names the group: the id of an element, or else a label of its own. */
    labelledby?: string
    label?: string
    disabled?: boolean
    onChange: (value: T) => void
  }

  let { options, value, labelledby, label, disabled = false, onChange }: Props = $props()

  /** The option Tab reaches: the picked one, or the first while none is. */
  const reached = $derived(Math.max(0, options.findIndex((option) => option.value === value)))
</script>

<div class="segments" role="radiogroup" aria-labelledby={labelledby} aria-label={label}>
  {#each options as option, i (option.value)}
    {@const checked = option.value === value}
    <button
      class="caelestis-bevel"
      role="radio"
      aria-checked={checked}
      tabindex={i === reached ? 0 : -1}
      title={option.title}
      {disabled}
      onclick={() => onChange(option.value)}
      onkeydown={(event) => arrows(event, options, i, (next) => onChange(next.value))}
    >
      {option.name}
    </button>
  {/each}
</div>

<style>
  .segments {
    display: flex;
    gap: 4px;
  }
  button {
    flex: 1;
    min-width: 40px;
    height: 28px;
    padding: 0 8px;
    color: var(--text);
    font: var(--size-small) / 1.3 var(--font);
    white-space: nowrap;
    cursor: pointer;
    --caelestis-bevel-size: 28px;
  }
  /* Classic: one track with the picked segment raised on it. */
  :global([data-caelestis-style='classic']) .segments {
    gap: 0;
    padding: 2px;
    border-radius: 6px;
    background: var(--raised);
  }
  :global([data-caelestis-style='classic']) button {
    height: 26px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--muted);
  }
  :global([data-caelestis-style='classic']) button:hover {
    color: var(--text);
  }
  :global([data-caelestis-style='classic']) [aria-checked='true'] {
    background: var(--selected);
    color: var(--text);
  }
  :global([data-caelestis-style='classic']) button:disabled {
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
