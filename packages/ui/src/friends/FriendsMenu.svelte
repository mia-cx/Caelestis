<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { tick, untrack } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import { anchorPopover } from '../foundations/popover.js'
  import type { FriendsMenuIntent, FriendsMenuModel } from './model.js'

  /**
   * The friends menu: a search over the painter's friends, each with their note and tags, and a
   * form to add, edit or remove one. It hangs from whatever opened it and closes on a press
   * outside it or Escape.
   */
  let { model, onIntent }: { model: FriendsMenuModel; onIntent: (intent: FriendsMenuIntent) => void } = $props()

  interface Form {
    /** While adding from the menu, the friend whose ID the painter typed, or null for none. */
    id: number | null
    readonly name: string
    note: string
    tags: string
    /** Whether the id and name came with the form, from Wplace, so they aren't typed. */
    readonly known: boolean
  }

  let menu: HTMLDivElement
  let query = $state('')
  let form = $state<Form | null>(null)
  let idText = $state('')
  let nameText = $state('')
  let confirming = $state(false)
  let problem = $state('')
  let fileInput: HTMLInputElement
  /** The name, note and tags the form opened with, so saving an edit sends only what changed. */
  let opened = { name: '', note: '', tags: '' }

  const byName = (left: { name: string }, right: { name: string }): number =>
    left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
  const shown = $derived.by(() => {
    const needle = query.trim().toLocaleLowerCase()
    const sorted = [...model.friends].sort(byName)
    if (needle === '') return sorted
    return sorted.filter((friend) =>
      [friend.name, `#${friend.id}`, friend.allianceName, friend.note, ...friend.tags].some((text) =>
        text.toLocaleLowerCase().includes(needle),
      ),
    )
  })
  const existing = $derived(form?.id != null && model.friends.some(({ id }) => id === form?.id))

  const focusFirst = async (): Promise<void> => {
    await tick()
    menu.querySelector<HTMLElement>('input:not([type="file"]), textarea')?.focus()
  }

  const openForm = (next: Form): void => {
    form = next
    opened = { name: next.name, note: next.note, tags: next.tags }
    idText = ''
    nameText = ''
    confirming = false
    problem = ''
    void focusFirst()
  }

  const backToList = (): void => {
    form = null
    confirming = false
    problem = ''
    void focusFirst()
  }

  // Open and close with the model, hanging from its anchor.
  $effect(() => {
    const { open, anchor } = model
    if (!open || anchor === null) {
      if (menu.matches(':popover-open')) menu.hidePopover()
      untrack(() => {
        form = null
        query = ''
      })
      return
    }
    if (!menu.matches(':popover-open')) menu.showPopover()
    const placement = anchorPopover(menu, { anchor: () => anchor.getBoundingClientRect(), side: 'beside', gap: 8 })
    void untrack(focusFirst)
    return placement.stop
  })

  // A new key opens the form on that player. Only the key counts: a model refresh with the same
  // key, such as the leaderboard arriving, keeps what the painter typed.
  const formKey = $derived(model.form?.key)
  $effect(() => {
    if (formKey === undefined) return
    untrack(() => {
      if (model.form !== undefined) openForm({ ...model.form.player, known: true })
    })
  })

  // Close on a press outside the menu and what opened it.
  $effect(() => {
    if (!model.open) return
    const press = (event: PointerEvent): void => {
      const path = event.composedPath()
      if (path.includes(menu) || (model.anchor !== null && path.includes(model.anchor))) return
      onIntent({ type: 'close' })
    }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  })

  const keydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (confirming) confirming = false
    else onIntent({ type: 'close' })
  }

  const typedId = (): number => Number(idText.trim().replace(/^#/, ''))

  /**
   * Turn the Add form into an edit of the friend whose ID was typed, with their saved name, note
   * and tags, so saving never clears them, and back into a blank Add form once the ID changes
   * again. Returns whether it just opened a friend.
   */
  const editTypedFriend = (): boolean => {
    if (form === null || form.known) return false
    const friend = model.friends.find(({ id }) => id === typedId())
    if ((friend?.id ?? null) === form.id) return false
    form.id = friend?.id ?? null
    nameText = friend?.name ?? ''
    form.note = friend?.note ?? ''
    form.tags = friend?.tags.join(', ') ?? ''
    opened = { name: nameText, note: form.note, tags: form.tags }
    return friend !== undefined
  }

  const save = (event: SubmitEvent): void => {
    event.preventDefault()
    if (form === null || editTypedFriend()) return
    const id = form.known ? form.id : typedId()
    const name = form.known ? form.name : nameText.trim()
    if (id === null || !Number.isSafeInteger(id) || id <= 0) {
      problem = m.friends_problem_id()
      return
    }
    if (name === '') {
      problem = m.friends_problem_name()
      return
    }
    const { note, tags } = form
    onIntent({
      type: 'save',
      id,
      ...(!existing || name !== opened.name ? { name } : {}),
      ...(!existing || note !== opened.note ? { note } : {}),
      ...(!existing || tags !== opened.tags ? { tags } : {}),
    })
    backToList()
  }

  const remove = (): void => {
    if (form?.id == null) return
    onIntent({ type: 'remove', id: form.id })
    backToList()
  }

  const pickFile = async (): Promise<void> => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file !== undefined) onIntent({ type: 'import', text: await file.text() })
  }
</script>

<MenuStyles />
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={menu}
  class="friends caelestis-menu caelestis-dropdown"
  popover="manual"
  role="dialog"
  aria-label={m.friends_title()}
  tabindex="-1"
  onkeydown={keydown}
>
  {#if form === null}
    <header>
      <h2>{m.friends_title()}</h2>
      <Button label={m.friends_import()} size="small" kind="ghost" iconOnly onclick={() => fileInput.click()}><Icon name="uploadFile" /></Button>
      <Button label={m.friends_export()} size="small" kind="ghost" iconOnly disabled={model.friends.length === 0} onclick={() => onIntent({ type: 'export' })}><Icon name="download" /></Button>
      <Button label={m.friends_add()} size="small" kind="ghost" iconOnly onclick={() => openForm({ id: null, name: '', note: '', tags: '', known: false })}><Icon name="addFriend" /></Button>
    </header>
    {#if model.importError}<p class="problem" role="alert">{model.importError}</p>{/if}
    {#if model.friends.length === 0}
      <div class="empty">
        <p>{m.friends_empty()}</p>
        <Button label={m.friends_import()} size="small" onclick={() => fileInput.click()} />
      </div>
    {:else}
      <input class="search caelestis-field" type="search" placeholder={m.friends_search()} aria-label={m.friends_search()} bind:value={query} />
      {#if shown.length === 0}
        <p class="empty">{m.friends_no_match({ query: query.trim() })}</p>
      {:else}
        <ul aria-label={m.friends_title()}>
          {#each shown as friend (friend.id)}
            <li>
              <p class="who"><span class="name">{friend.name}</span> <span class="muted">#{friend.id}</span>{#if friend.allianceName}<span class="muted alliance">{friend.allianceName}</span>{/if}{#if !friend.synced}<span class="unsynced caelestis-badge">{m.friends_not_synced()}</span>{/if}</p>
              <div class="actions">
                {#if friend.located}
                  <Button label={m.friends_fly_to({ name: friend.name })} title={m.friends_fly_to_title()} size="small" kind="ghost" iconOnly onclick={() => onIntent({ type: 'fly', id: friend.id })}><Icon name="flyTo" /></Button>
                {/if}
                <Button label={m.friends_edit_name({ name: friend.name })} title={m.friends_edit_title()} size="small" kind="ghost" iconOnly onclick={() => openForm({ ...friend, tags: friend.tags.join(', '), known: true })}><Icon name="rename" /></Button>
              </div>
              {#if friend.tags.length > 0}
                <p class="tags">{#each friend.tags as tag (tag)}<button type="button" class="tag caelestis-badge" title={m.friends_show_tagged({ tag })} onclick={() => (query = tag)}>{tag}</button>{/each}</p>
              {/if}
              {#if friend.note}<p class="note">{friend.note}</p>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {:else}
    <form onsubmit={save} novalidate>
      <header>
        <Button label={m.friends_back()} size="small" kind="ghost" iconOnly onclick={backToList}><Icon name="arrowBack" /></Button>
        <h2>{form.known ? form.name : existing ? m.friends_edit() : m.friends_add()}{#if form.known}{" "}<span class="muted">#{form.id}</span>{/if}</h2>
      </header>
      {#if !form.known}
        <label>{m.friends_field_id()}<input class="caelestis-field" inputmode="numeric" autocomplete="off" bind:value={idText} onchange={editTypedFriend} /></label>
        <label>{m.friends_field_name()}<input class="caelestis-field" maxlength={model.limits.name} autocomplete="off" bind:value={nameText} /></label>
      {/if}
      <label>{m.friends_field_note()}<textarea class="caelestis-field" rows="3" maxlength={model.limits.note} bind:value={form.note}></textarea></label>
      <label>{m.friends_field_tags()}<input class="caelestis-field" placeholder={m.friends_field_tags_placeholder()} autocomplete="off" bind:value={form.tags} /></label>
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
      {#if confirming}
        <div class="confirm">
          <p>{m.friends_remove_confirm({ name: form.known ? form.name : nameText })}</p>
          <div class="row">
            <Button label={m.friends_remove_friend()} size="small" kind="danger" onclick={remove} />
            <Button label={m.common_cancel()} size="small" kind="ghost" onclick={() => (confirming = false)} />
          </div>
        </div>
      {:else}
        <div class="row">
          <Button type="submit" label={existing ? m.friends_save_changes() : m.friends_add()} size="small" kind="primary" />
          <Button label={m.common_cancel()} size="small" kind="ghost" onclick={backToList} />
          {#if existing}<span class="end"><Button label={m.friends_remove()} size="small" kind="danger-ghost" onclick={() => (confirming = true)} /></span>{/if}
        </div>
      {/if}
    </form>
  {/if}
  <input bind:this={fileInput} type="file" accept=".csv,text/csv" hidden onchange={pickFile} />
</div>

<style>
  .friends { inline-size: min(21rem, calc(100vw - 1rem)); max-block-size: min(32rem, calc(100dvh - 1rem)); padding: 0.75rem; gap: 0.5rem; line-height: 1.4; }
  header { display: flex; align-items: center; gap: 0.25rem; }
  h2 { flex: 1; min-inline-size: 0; margin: 0; font-size: 1rem; font-weight: 600; overflow-wrap: anywhere; }
  p { margin: 0; }
  .muted { color: var(--caelestis-muted-text); font-weight: 400; }
  input, textarea { box-sizing: border-box; inline-size: 100%; font: inherit; color: inherit; border: 1px solid color-mix(in oklab, currentColor 25%, transparent); border-radius: var(--caelestis-radius); padding: 0.375rem 0.625rem; background: var(--caelestis-raised-surface); }
  input { block-size: 2rem; }
  textarea { resize: vertical; min-block-size: 4.5rem; }
  input:focus-visible, textarea:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  .search { flex: none; }
  ul { list-style: none; margin: 0 -0.75rem; padding: 0 0.75rem; overflow-y: auto; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 0.25rem; row-gap: 0.25rem; padding-block: 0.5rem; }
  li + li { border-block-start: 1px solid color-mix(in oklab, currentColor 10%, transparent); }
  li > :not(.actions) { grid-column: 1; }
  .actions { grid-column: 2; grid-row: 1 / span 3; display: flex; align-items: start; }
  .who { overflow-wrap: anywhere; }
  .name { font-weight: 600; }
  .alliance::before { content: ' · '; }
  .unsynced { display: inline-block; margin-inline-start: 0.375rem; border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: var(--caelestis-pill-radius); padding: 0 0.375rem; color: var(--caelestis-muted-text); font: 500 0.6875rem/1.125rem var(--caelestis-font); white-space: nowrap; vertical-align: 0.0625rem; }
  .tags { display: flex; flex-wrap: wrap; gap: 0.25rem; }
  .tag { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); border-radius: var(--caelestis-pill-radius); padding: 0 0.5rem; background: color-mix(in oklab, currentColor 8%, transparent); color: inherit; font: 500 0.75rem/1.25rem var(--caelestis-font); cursor: pointer; }
  .tag:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 1px; }
  .note { color: var(--caelestis-muted-text); white-space: pre-line; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .empty { display: grid; justify-items: start; gap: 0.5rem; color: var(--caelestis-muted-text); padding-block: 0.25rem; }
  form { display: grid; gap: 0.625rem; }
  label { display: grid; gap: 0.25rem; font-weight: 500; }
  .row { display: flex; align-items: center; gap: 0.375rem; }
  .end { margin-inline-start: auto; }
  .confirm { display: grid; gap: 0.5rem; }
  .problem { color: var(--caelestis-danger); overflow-wrap: anywhere; }
</style>
