<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  /**
   * The pace legend for a crowded server: rows toggle painters' lines, and "All users", the
   * template's own pace lines, stays pinned at the top whatever the search says.
   */
  import type { PainterTotal } from '@caelestis/shared'
  import { MAX_SELECTED_PAINTERS } from './pace-selection.svelte.js'
  import { painterColour, painterLabel, rankPainters } from './painter-identity.js'
  import SearchableMenu from './SearchableMenu.svelte'

  let {
    options,
    selected,
    onToggle,
    onSetAll,
    allUsersShown,
    onToggleAllUsers,
    onHover,
  }: {
    options: readonly PainterTotal[]
    selected: ReadonlySet<number>
    onToggle: (wplaceUserId: number) => void
    onSetAll: (shown: boolean) => void
    /** Whether the template's own rolling pace lines, everyone together, are drawn. */
    allUsersShown: boolean
    onToggleAllUsers: () => void
    /** The row under the pointer or keyboard, so the chart can spotlight that painter's line. */
    onHover: (wplaceUserId: number | null) => void
  } = $props()

  const full = $derived(selected.size >= MAX_SELECTED_PAINTERS)

  const summary = $derived.by(() => {
    const first = options.find((painter) => selected.has(painter.wplaceUserId))
    const painters =
      selected.size === 0
        ? null
        : selected.size === 1 && first !== undefined
          ? painterLabel(first)
          : full
            ? m.picker_selected_max({ selected: selected.size, total: options.length })
            : m.picker_selected({ selected: selected.size, total: options.length })
    if (allUsersShown)
      return painters === null ? m.picker_all_users() : m.picker_all_users_and({ painters })
    return painters ?? m.picker_none()
  })
</script>

<SearchableMenu
  label={m.picker_label()}
  searchLabel={m.picker_search()}
  rows={options}
  search={rankPainters}
  key={(painter) => String(painter.wplaceUserId)}
  disabled={(painter) => full && !selected.has(painter.wplaceUserId)}
  onSelect={(painter) => onToggle(painter.wplaceUserId)}
  onHighlight={(painter) => onHover(painter?.wplaceUserId ?? null)}
  checked={(painter) => selected.has(painter.wplaceUserId)}
  states={[m.picker_drawn(), m.picker_not_drawn()]}
  pinned={{
    label: m.stats_all_users(),
    swatch: 'var(--pace-short)',
    checked: allUsersShown,
    onSelect: onToggleAllUsers,
  }}
  empty={m.picker_empty()}
  noMatch={m.picker_no_match()}
>
  {#snippet trigger()}<span>{summary}</span>{/snippet}
  {#snippet header()}
    {#if options.length > 0}
      <div class="mb-2 flex gap-2" role="group" aria-label={m.picker_all_lines()}>
        <button type="button" class="btn btn-xs btn-soft flex-1" onclick={() => onSetAll(true)}>
          {options.length > MAX_SELECTED_PAINTERS
            ? m.picker_show_first({ count: MAX_SELECTED_PAINTERS })
            : m.picker_show_all()}
        </button>
        <button type="button" class="btn btn-xs btn-soft flex-1" onclick={() => onSetAll(false)}>
          {m.picker_hide_all()}
        </button>
      </div>
    {/if}
  {/snippet}
  {#snippet row(painter)}
    <span
      class="size-2.5 shrink-0 rounded-full"
      style:background={painterColour(painter.wplaceUserId)}
      style:opacity={selected.has(painter.wplaceUserId) ? 1 : 0.4}
      aria-hidden="true"
    ></span>
    <span class="min-w-0 flex-1 truncate">{painterLabel(painter)}</span>
    <span class="shrink-0 text-[10px] tabular-nums text-base-content/50">
      {painter.placed.toLocaleString()} px
    </span>
  {/snippet}
</SearchableMenu>
