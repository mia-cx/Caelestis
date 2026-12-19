<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import SearchableMenu from './SearchableMenu.svelte'

  interface PaceOption {
    readonly key: string
    readonly colour: string
    readonly selected: boolean
    readonly available: boolean
  }

  let { options, onToggle }: { options: readonly PaceOption[]; onToggle: (key: string) => void } =
    $props()

  const drawn = $derived(options.filter((option) => option.selected && option.available))
  const summary = $derived(
    drawn.length === 0
      ? m.pace_picker_none()
      : drawn.length <= 2
        ? drawn.map((option) => option.key).join(', ')
        : m.pace_picker_lines({ count: drawn.length }),
  )
</script>

<SearchableMenu
  label={m.pace_picker_label({ summary })}
  searchLabel={m.pace_picker_search()}
  rows={options}
  search={(rows, query) => rows.filter((option) => option.key.includes(query.trim().toLowerCase()))}
  key={(option) => option.key}
  disabled={(option) => !option.available}
  title={(option) => (option.available ? m.pace_picker_rolling() : m.pace_picker_no_history())}
  onSelect={(option) => onToggle(option.key)}
  checked={(option) => option.selected && option.available}
  states={[m.picker_drawn(), m.picker_not_drawn()]}
  noMatch={m.pace_picker_no_match()}
>
  {#snippet trigger()}<span>{summary}</span>{/snippet}
  {#snippet row(option)}
    <span class="h-0.5 w-3 shrink-0 rounded-full" style:background={option.colour} aria-hidden="true"></span>
    <span class="min-w-0 flex-1 font-medium">{option.key}</span>
    {#if !option.available}<span class="sr-only">{m.pace_picker_no_history()}</span>{/if}
  {/snippet}
</SearchableMenu>
