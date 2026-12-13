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
  /** A segmented control (DESIGN.md): one of a few options, as a radio group. */
  type Props = {
    options: { value: T; name: string; title?: string }[]
    value: T
    /** The id of the element naming the group. */
    labelledby: string
    onChange: (value: T) => void
  }

  let { options, value, labelledby, onChange }: Props = $props()
</script>

<div class="segments" role="radiogroup" aria-labelledby={labelledby}>
  {#each options as option, i (option.value)}
    {@const checked = option.value === value}
    <button
      role="radio"
      aria-checked={checked}
      tabindex={checked ? 0 : -1}
      title={option.title}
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
    padding: 2px;
    border-radius: 6px;
    background: var(--raised);
  }
  button {
    min-width: 40px;
    height: 26px;
    padding: 0 8px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--muted);
    font: 12px/1.3 system-ui, sans-serif;
    cursor: pointer;
  }
  button:hover {
    color: var(--text);
  }
  [aria-checked='true'] {
    background: var(--selected);
    color: var(--text);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
