<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { tick } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { anchorPopover } from '../foundations/popover.js'
  import type { ChallengesIntent, ChallengesModel } from './model.js'

  /**
   * The Christmas event's challenges: the stickers the painter's album misses first, then the
   * rest. Choosing one moves the map to its village. It hangs from whatever opened it, follows it,
   * and stays open through choices and presses on the map, so a painter can work down the list. It
   * closes on its close button or Escape.
   */
  let { model, onIntent }: { model: ChallengesModel; onIntent: (intent: ChallengesIntent) => void } = $props()

  let menu: HTMLDivElement | undefined = $state()

  const groups = $derived(
    [
      { id: 'missing', title: m.event_challenges_missing(), challenges: model.missing },
      { id: 'others', title: m.event_challenges_others(), challenges: model.others },
    ].filter(({ challenges }) => challenges.length > 0),
  )

  // Each redraw brings a new model; only opening or a new anchor moves the menu and focus.
  const open = $derived(model.open)
  const anchor = $derived(model.anchor)

  // A challenge someone took leaves the list with its row; focus on that row goes to the next one.
  $effect.pre(() => {
    void groups
    const root = menu?.getRootNode() as Document | ShadowRoot | undefined
    const focused = root?.activeElement
    if (!(focused instanceof HTMLElement) || !focused.matches('.challenge')) return
    const rows = [...(menu?.querySelectorAll<HTMLElement>('.challenge') ?? [])]
    const at = rows.indexOf(focused)
    void tick().then(() => {
      if (root?.activeElement === focused || !open) return
      // Redrawing can also move a row that stays, which drops focus from it too.
      const next = [...rows.slice(at), ...rows.slice(0, at).reverse()].find((row) => row.isConnected)
      ;(next ?? menu)?.focus({ preventScroll: true })
    })
  })

  $effect(() => {
    if (menu === undefined) return
    if (!open || anchor === null) {
      if (menu.matches(':popover-open')) menu.hidePopover()
      return
    }
    if (!menu.matches(':popover-open')) menu.showPopover()
    // Its button can sit in a dock's overflow menu, which closes on the press that opens this one;
    // the menu then stays where the button was.
    let at = anchor.getBoundingClientRect()
    const lastShown = (): DOMRect => {
      const rect = anchor.getBoundingClientRect()
      if (rect.width > 0) at = rect
      return at
    }
    const placement = anchorPopover(menu, { anchor: lastShown, side: 'beside', gap: 8 })
    menu.focus({ preventScroll: true })
    // Opening the panel or editing the layout moves the anchor.
    let frame = requestAnimationFrame(function follow() {
      const { left, top } = at
      const now = lastShown()
      if (now.left !== left || now.top !== top) placement.place()
      frame = requestAnimationFrame(follow)
    })
    return () => {
      cancelAnimationFrame(frame)
      placement.stop()
    }
  })

  const go = (key: string): void => {
    if (menu !== undefined) onIntent({ type: 'go', key, covers: menu.getBoundingClientRect() })
  }

  /** Close and hand focus back to what opened the menu. */
  const close = (): void => {
    const opener = anchor
    onIntent({ type: 'close' })
    if (opener instanceof HTMLElement) opener.focus()
  }

  const keydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
</script>

<MenuStyles />
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={menu}
  class="challenges caelestis-menu caelestis-dropdown"
  popover="manual"
  role="dialog"
  aria-labelledby="challenges-title"
  tabindex="-1"
  onkeydown={keydown}
>
  <header>
    <h2 id="challenges-title">{m.event_challenges_title()}</h2>
    {#if model.joined}
      <!-- `ariaDisabled` keeps keyboard focus on it while it is busy. -->
      <Button
        label={model.refresh === 'busy' ? m.event_challenges_refreshing() : m.event_challenges_refresh()}
        size="small"
        kind="ghost"
        iconOnly
        ariaDisabled={model.refresh === 'busy' || model.refresh === 'unavailable'}
        onclick={() => onIntent({ type: 'refresh' })}
      ><Icon name="reset" /></Button>
    {/if}
    <!-- On a narrow phone the menu covers what opened it. -->
    <Button label={m.common_close()} size="small" kind="ghost" iconOnly onclick={close}><Icon name="close" /></Button>
  </header>
  {#if model.refresh === 'failed'}<p class="problem" role="alert">{m.event_challenges_refresh_failed()}</p>{/if}
  {#if !model.joined}
    <p class="empty">{m.event_challenges_unjoined()}</p>
  {:else if groups.length === 0}
    <p class="empty">{m.event_challenges_empty()}</p>
  {:else}
    <div class="groups" aria-busy={model.refresh === 'busy'}>
      {#each groups as group (group.id)}
        <section aria-labelledby="challenges-{group.id}">
          <h3 id="challenges-{group.id}">{group.title}</h3>
          <ul>
            {#each group.challenges as challenge (challenge.key)}
              <li>
                <button type="button" class="challenge" onclick={() => go(challenge.key)}>
                  <span class="sticker">{challenge.sticker}</span>
                  {#if challenge.rarity}<span class="rarity" data-rarity={challenge.rarity.id}>{challenge.rarity.label}</span>{/if}
                  <span class="village">{challenge.village}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  .challenges { inline-size: min(20rem, calc(100vw - 1rem)); max-block-size: min(32rem, calc(100dvh - 1rem)); padding: 0.75rem; gap: 0.5rem; line-height: 1.4; }
  .challenges:focus { outline: none; }
  header { display: flex; align-items: center; gap: 0.25rem; }
  h2 { flex: 1; min-inline-size: 0; margin: 0; font-size: 1rem; font-weight: 600; }
  h3 { margin: 0; padding-block: 0.25rem; font-size: 0.8125rem; font-weight: 600; color: var(--caelestis-muted-text); }
  .groups { display: grid; min-block-size: 0; gap: 0.5rem; margin-inline: -0.5rem; padding-inline: 0.5rem; overflow-y: auto; overscroll-behavior: contain; }
  ul { list-style: none; margin: 0 -0.5rem; padding: 0; }
  .challenge { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 0.75rem; align-items: baseline; box-sizing: border-box; inline-size: 100%; min-block-size: 2.75rem; padding: 0.375rem 0.5rem; border: 0; border-radius: var(--caelestis-radius); background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; touch-action: manipulation; }
  .challenge:hover { background: var(--menu-hover); }
  .challenge:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .sticker { font-weight: 600; overflow-wrap: anywhere; }
  .village { grid-column: 1 / -1; overflow: hidden; color: var(--caelestis-muted-text); text-overflow: ellipsis; white-space: nowrap; }
  .rarity { display: inline-flex; align-items: center; gap: 0.375rem; }
  /* The hue Wplace gives each rarity, in tones that read on its light and dark themes. */
  .rarity::before { content: ''; inline-size: 0.5rem; block-size: 0.5rem; background: var(--rarity); }
  [data-rarity='common'] { --rarity: #8492ad; }
  [data-rarity='rare'] { --rarity: #3b87e0; }
  [data-rarity='epic'] { --rarity: #a35fdd; }
  [data-rarity='legendary'] { --rarity: #e08a1e; }
  .problem { margin: 0; color: var(--caelestis-danger); }
  .empty { margin: 0; color: var(--caelestis-muted-text); }
</style>
