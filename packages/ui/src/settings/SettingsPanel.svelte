<script lang="ts">
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import Toggle from '../foundations/Toggle.svelte'
  import GlobalSettings from './GlobalSettings.svelte'
  import { shift, tokenized } from '../foundations/motion.js'
  import type { IconName } from '../foundations/icons.svelte.js'
  import {
    keyBindingFromStroke,
    keyBindingLabel,
    SHORTCUT_IDS,
    SHORTCUTS,
    type ShortcutCategory,
    type ShortcutId,
    shortcutLabel,
    SIMULATED_INPUT_IDS,
    simulatedInputOn,
  } from '@caelestis/shared'
  import type { AccessTokenScope, GlobalSettingsIntent, SettingsIntent, SettingsModel, SettingsServerModel } from './model.js'

  let { model, onIntent }: { model: SettingsModel; onIntent?: (intent: SettingsIntent) => void } = $props()
  const SHORTCUT_CATEGORIES: readonly ShortcutCategory[] = ['Painting', 'Overlay']
  const SHORTCUT_ACTIONS = SHORTCUT_IDS.map((id) => ({ id, ...SHORTCUTS[id] }))
  const shortcutActionLabel = (id: ShortcutId): string => SHORTCUTS[id].label
  /**
   * The action whose key control is waiting for a keystroke. While set, that control carries
   * `data-caelestis-key-capture` (KEY_CAPTURE_ATTRIBUTE in @caelestis/shared), which the
   * userscript's key map treats like a text field so no shortcut fires from the recorded key.
   */
  let recording = $state<ShortcutId | null>(null)
  const displacedNotice = (): string => {
    const change = model.shortcuts.lastChange
    if (change === undefined || change.displaced.length === 0) return ''
    const { bindings, platform } = model.shortcuts
    const key = shortcutLabel(bindings[change.id], platform)
    const sentences = [`${key} was taken from ${change.displaced.map(shortcutActionLabel).join(' and ')}.`]
    // An action can hold several chords; losing one is not the same as losing its key.
    const emptied = change.displaced.filter((id) => bindings[id].length === 0)
    if (emptied.length > 0) {
      const verb = emptied.length === 1 ? 'has' : 'have'
      sentences.push(`${emptied.map(shortcutActionLabel).join(' and ')} now ${verb} no key.`)
    }
    for (const id of change.displaced) {
      if (bindings[id].length === 0) continue
      sentences.push(`${shortcutActionLabel(id)} still has ${shortcutLabel(bindings[id], platform)}.`)
    }
    return sentences.join(' ')
  }
  const shortcutStatus = $derived(
    recording !== null ? 'Press the new key. Esc keeps the current one.' : displacedNotice(),
  )
  const recordKey = (event: KeyboardEvent, id: ShortcutId): void => {
    if (recording !== id) return
    // While recording, every key belongs to this control: nothing scrolls, tabs away, or triggers.
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      recording = null
      return
    }
    const binding = keyBindingFromStroke(event, model.shortcuts.platform)
    // A bare modifier is the start of a chord; the other platform's command key is not ours.
    if (binding === null) return
    recording = null
    emit({ type: 'set-shortcut-binding', id, binding })
  }
  const keyControlName = (label: string, id: ShortcutId): string => {
    if (recording === id) return `Press a new key for ${label}`
    const current = shortcutLabel(model.shortcuts.bindings[id], model.shortcuts.platform)
    return `Change key for ${label}, now ${current === '' ? 'not set' : current}`
  }
  let addServer = $state('')
  let tokenDrafts = $state<Record<string, string>>({})
  let accessLabelDrafts = $state<Record<string, string>>({})
  let accessScopeDrafts = $state<Record<string, AccessTokenScope>>({})
  let accessCreated = $state<Record<string, number>>({})
  const emit = (intent: SettingsIntent): void => onIntent?.(intent)
  const emitGlobal = (intent: GlobalSettingsIntent): void => emit(intent)

  /**
   * Settings nest like iOS Settings: the top level lists categories, and each opens as a page with
   * a back button. A server's page is `server:` and its address.
   */
  type PageId =
    | 'servers' | 'notifications' | 'painters' | 'privacy' | 'painting' | 'danger'
    | 'keyboard' | 'accessibility' | 'performance' | 'about' | 'diagnostics' | `server:${string}`
  const TITLES: Record<Exclude<PageId, `server:${string}`>, string> = {
    servers: 'Servers',
    notifications: 'Notifications',
    painters: 'Other painters',
    privacy: 'Privacy and sharing',
    painting: 'Painting',
    danger: 'Danger zone',
    keyboard: 'Keyboard',
    accessibility: 'Accessibility',
    performance: 'Performance',
    about: 'About',
    diagnostics: 'Diagnostics',
  }
  let path = $state<PageId[]>([])
  /** 1 while going deeper, -1 while coming back, so the page slide runs the right way. */
  let direction = $state(1)
  const current = $derived(path.at(-1))
  const serverOf = (id: PageId | undefined): SettingsServerModel | undefined =>
    id?.startsWith('server:') ? model.servers.find((server) => `server:${server.url}` === id) : undefined
  const pageTitle = (id: PageId | undefined): string =>
    id === undefined ? 'Settings' : id.startsWith('server:') ? (serverOf(id)?.name ?? 'Server') : TITLES[id as keyof typeof TITLES]

  // A server's page shows its token and access tokens, which load while it is open.
  const open = (id: PageId): void => {
    direction = 1
    path = [...path, id]
    const server = serverOf(id)
    if (server !== undefined) emit({ type: 'toggle-server', url: server.url, expanded: true })
  }
  const back = (): void => {
    const server = serverOf(current)
    direction = -1
    path = path.slice(0, -1)
    if (server !== undefined) emit({ type: 'toggle-server', url: server.url, expanded: false })
  }
  // A server that disconnects takes its page with it.
  $effect(() => {
    if (current?.startsWith('server:') && serverOf(current) === undefined) path = path.slice(0, -1)
  })

  const slide = tokenized(shift, '--caelestis-duration-fast')
  const onCount = (values: readonly (boolean | undefined)[]): number => values.filter((value) => value === true).length
  const dangerSummary = $derived.by(() => {
    const on = SIMULATED_INPUT_IDS.filter((id) => simulatedInputOn(model.simulatedInput, id)).length
    return on === 0 ? 'All off' : `${on} on`
  })
  const tokenStatus = (server: SettingsServerModel): string =>
    server.message ?? (server.status === 'needs-token'
      ? 'This server needs an access token from whoever runs it.'
      : server.status === 'unreachable'
        ? (server.error ?? 'Could not be reached.')
        : server.tokenUsable === false
          ? 'Your saved token was not accepted. Connected without it.'
          : server.isAdmin ? 'Your token can change this server.' : 'Your token can read this server.')
  const submitServer = (): void => {
    const url = addServer.trim()
    if (url === '') return
    emit({ type: 'add-server', url })
  }
  const submitToken = (server: SettingsServerModel): void => {
    const token = (tokenDrafts[server.url] ?? '').trim()
    if (token !== '') emit({ type: 'update-server-token', url: server.url, token })
  }
  const submitAccessToken = (server: SettingsServerModel): void => {
    const label = (accessLabelDrafts[server.url] ?? '').trim()
    if (label === '') return
    emit({
      type: 'create-access-token',
      url: server.url,
      label,
      scope: accessScopeDrafts[server.url] ?? 'report',
    })
  }
  const dateText = (at: number): string =>
    at === 0
      ? 'unknown'
      : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

  let previousServerCount = $state<number | null>(null)
  $effect(() => {
    const nextServerCount = model.servers.length
    if (previousServerCount !== null && nextServerCount > previousServerCount) addServer = ''
    previousServerCount = nextServerCount

    const retained = Object.fromEntries(
      Object.entries(tokenDrafts).filter(([url]) => model.servers.some((server) => server.url === url && server.expanded)),
    )
    if (Object.keys(retained).length !== Object.keys(tokenDrafts).length) tokenDrafts = retained
    for (const server of model.servers) {
      const created = server.accessTokens?.created
      if (created === undefined || accessCreated[server.url] === created) continue
      if (accessCreated[server.url] !== undefined) {
        accessLabelDrafts[server.url] = ''
        accessScopeDrafts[server.url] = 'report'
      }
      accessCreated[server.url] = created
    }
  })
</script>

<MenuStyles />

{#snippet navRow(id: PageId, icon: IconName, summary = '', danger = false)}
  <button class="nav-row" class:danger type="button" onclick={() => open(id)}>
    <span class="chip" aria-hidden="true"><Icon name={icon} /></span>
    <span class="nav-label">{pageTitle(id)}</span>
    {#if summary !== ''}<span class="nav-summary">{summary}</span>{/if}
    <span class="chevron" aria-hidden="true"><Icon name="chevronRight" size="1rem" /></span>
  </button>
{/snippet}

<div class="settings">
  {#each [current] as page (page ?? 'root')}
    <div class="settings-page" in:slide|global={{ distance: '--caelestis-distance-large', dx: direction, blur: '--caelestis-blur-small' }} out:slide|global={{ distance: '--caelestis-distance-large', dx: -direction, blur: '--caelestis-blur-small' }}>
      {#if page !== undefined}
        <div class="page-head">
          <Button label={`Back to ${pageTitle(path.at(-2))}`} kind="ghost" size="small" iconOnly onclick={back}><Icon name="arrowBack" /></Button>
          <h3>{pageTitle(page)}</h3>
        </div>
      {/if}
      {@render pageContents(page)}
    </div>
  {/each}
</div>

{#snippet pageContents(page: PageId | undefined)}
{#if page === undefined}
  <nav class="nav-list" aria-label="Settings">
    {@render navRow('servers', 'server', `${model.servers.length} ${model.servers.length === 1 ? 'server' : 'servers'}`)}
    {@render navRow('notifications', 'bell', `${onCount([model.notifyRegressions, model.notifyGriefing, model.notifyUpdates, model.notifyActivity])} on`)}
    {@render navRow('painters', 'painters', model.showPresence ? 'On' : 'Off')}
    {@render navRow('privacy', 'shield')}
    {@render navRow('painting', 'toolBrush')}
    {@render navRow('keyboard', 'keyboard', model.shortcuts.customised ? 'Customised' : '')}
    {@render navRow('accessibility', 'eye')}
    {@render navRow('performance', 'speed', `${onCount((model.wplacePatches ?? []).map((patch) => patch.enabled))} of ${(model.wplacePatches ?? []).length} fixes`)}
    {@render navRow('about', 'info', model.userscriptVersion ?? '')}
  </nav>
{:else if page === 'servers'}
  <div class="connect">
    <input class="caelestis-field" type="url" bind:value={addServer} placeholder="https://templates.example.org" aria-label="Server address" onkeydown={(event) => { if (event.key === 'Enter') submitServer() }} />
    <Button label="Add" kind="primary" size="small" disabled={model.addServerPending === true} onclick={submitServer} />
  </div>
  {#if model.addServerMessage !== undefined}<p class="message" role="status">{model.addServerMessage}</p>{/if}

  <div class="servers">
    {#each model.servers as server (server.url)}
      <section class="server">
        <button class="server-head" type="button" onpointerenter={() => emit({ type: 'prefetch-server', url: server.url })} onclick={() => open(`server:${server.url}`)}>
          <span class="server-name" title={server.url}>{server.name}</span>
          {#if server.version !== undefined}<span class="server-version" title={`Backend ${server.version}`}>{server.version}</span>{/if}
          {#if server.status !== 'connected'}<span class:warning={server.status === 'needs-token'} class="badge caelestis-badge">{server.status === 'needs-token' ? 'token' : 'offline'}</span>{/if}
          <span class="chevron" aria-hidden="true"><Icon name="chevronRight" size="1rem" /></span>
        </button>
        {#if server.outdated !== undefined}<p class="subtle warn">Older than this userscript expects ({server.outdated.expected})</p>{/if}
        {#if server.status === 'unreachable' && server.error !== undefined}<p class="subtle">{server.error}</p>{/if}
      </section>
    {/each}
  </div>
{:else if serverOf(page) !== undefined}
  {@const server = serverOf(page)!}
          <div class="server-body">
            <div class="token-row">
              <input class="caelestis-field" type="password" autocomplete="off" value={tokenDrafts[server.url] ?? ''} oninput={(event) => tokenDrafts[server.url] = event.currentTarget.value} placeholder={server.tokenSaved ? '••••••••' : 'Access token'} aria-label="Your access token for this server" onkeydown={(event) => { if (event.key === 'Enter') submitToken(server) }} />
              <Button label={server.status === 'connected' ? 'Update' : 'Connect'} kind="primary" size="small" disabled={server.pending === true} onclick={() => submitToken(server)} />
            </div>
            <p class:error={server.message !== undefined} class="subtle" role="status">{tokenStatus(server)}</p>
            {#if server.accessTokens !== undefined}
              <section class="access-tokens" aria-label="Access tokens">
                <h3>Access tokens</h3>
                {#if server.accessTokens.status === 'loading'}
                  <p class="subtle token-note">Loading…</p>
                {:else if server.accessTokens.status === 'error'}
                  <p class="subtle token-note">Could not read the tokens on this server.</p>
                {:else if server.accessTokens.tokens.length === 0}
                  <p class="subtle token-note">{server.accessTokens.hasMore ? 'No tokens on this page.' : 'No tokens yet. Anyone with the address can read this server.'}</p>
                {:else}
                  <div class="access-list">
                    {#each server.accessTokens.tokens as token (token.tokenHash)}
                      <div class="access-token">
                        <div class="access-copy"><span title={token.label}>{token.label}</span><small>{token.bootstrap ? "admin · set in the server's environment" : `${token.scope.replace('_', ' ')} · ${dateText(token.createdAt)}`}</small></div>
                        {#if !token.bootstrap}<Button label={`Delete ${token.label}`} kind="ghost" size="small" iconOnly ariaDisabled={token.pending === true} onclick={() => emit({ type: 'revoke-access-token', url: server.url, tokenHash: token.tokenHash, label: token.label })}><Icon name="close" /></Button>{/if}
                      </div>
                    {/each}
                  </div>
                {/if}
                {#if server.accessTokens.hasMore}<Button label="Load more" kind="ghost" size="compact" disabled={server.accessTokens.loadingMore === true} onclick={() => emit({ type: 'load-more-access-tokens', url: server.url })} />{/if}
                <div class="new-token">
                  <div class="new-token-row">
                    <input class="caelestis-field" type="text" maxlength="128" value={accessLabelDrafts[server.url] ?? ''} oninput={(event) => accessLabelDrafts[server.url] = event.currentTarget.value} placeholder="Who is it for?" aria-label="New token label" onkeydown={(event) => { if (event.key === 'Enter') submitAccessToken(server) }} />
                    <select class="caelestis-select" aria-label="New token scope" value={accessScopeDrafts[server.url] ?? 'report'} onchange={(event) => accessScopeDrafts[server.url] = event.currentTarget.value as AccessTokenScope}><option value="read">Read</option><option value="report">Report</option><option value="admin">Admin</option></select>
                    <Button label="Create" kind="primary" size="small" disabled={server.accessTokens.creating === true} onclick={() => submitAccessToken(server)} />
                  </div>
                  {#if server.accessTokens.createError !== undefined}<p class="error token-error" role="status">{server.accessTokens.createError}</p>{/if}
                </div>
              </section>
            {/if}
            <Button label="Disconnect" kind="danger-ghost" size="small" disabled={server.pending === true} onclick={() => emit({ type: 'disconnect-server', url: server.url })} />
          </div>
{:else if page === 'notifications'}
  <GlobalSettings section="notifications" heading={false} {model} onIntent={emitGlobal} />
{:else if page === 'painters'}
  <GlobalSettings section="other-painters" heading={false} {model} onIntent={emitGlobal} />
{:else if page === 'privacy'}
  <GlobalSettings section="privacy" heading={false} {model} onIntent={emitGlobal} />
{:else if page === 'danger'}
  <GlobalSettings section="dangerous" heading={false} {model} onIntent={emitGlobal} />
{:else if page === 'accessibility'}
  {#if model.darkTheme !== undefined}
    <SettingRow label="Dark theme" hint="Wplace's own theme, which Caelestis follows.">{#snippet children()}<Toggle label="Dark theme" checked={model.darkTheme ?? false} onChange={(value) => emit({ type: 'set-dark-theme', value })} />{/snippet}</SettingRow>
  {/if}
  <GlobalSettings section="accessibility" heading={false} {model} onIntent={emitGlobal} />
{:else if page === 'performance'}
  <GlobalSettings section="wplace-performance" heading={false} {model} onIntent={emitGlobal} />
  <div class="colour-order">
    <label for="marker-budget">Visible marker limit<small>Approximate GPU target per marker kind across the viewport</small></label>
    <select class="caelestis-select" id="marker-budget" value={model.markerBudget} onchange={(event) => emit({ type: 'set-marker-budget', value: Number(event.currentTarget.value) })}>
      {#each model.markerBudgetOptions as option (option)}<option value={option}>{option.toLocaleString('en')}</option>{/each}
    </select>
  </div>
{:else if page === 'about'}
  {#if model.userscriptVersion !== undefined}
    <SettingRow label={model.build === 'extension' ? 'Extension' : 'Userscript'}>{#snippet children()}<span class="muted">{model.userscriptVersion}</span>{/snippet}</SettingRow>
  {/if}
  {#if model.otherBuild !== undefined}
    {@const other = model.otherBuild}
    <p class="subtle">The {other} is installed too. Move your servers and settings between the two.</p>
    <div class="transfer">
      <Button label={`Import from ${other}`} kind="ghost" size="small" onclick={() => emit({ type: 'import-from-other-build' })} />
      <Button label={`Send to ${other}`} kind="ghost" size="small" onclick={() => emit({ type: 'send-to-other-build' })} />
    </div>
  {/if}
  <nav class="nav-list">{@render navRow('diagnostics', 'bug')}</nav>
{:else if page === 'diagnostics'}
  <GlobalSettings section="diagnostics" heading={false} {model} onIntent={emitGlobal} />
  {#if model.profile !== undefined}
    <section class="profile" aria-label="Performance profile">
      <p class="subtle">{model.profile.note}</p>
      {#each model.profile.metrics as metric (metric.id)}<div class="metric"><span>{metric.label}</span><strong>{metric.value}</strong></div>{/each}
      <div class="profile-actions"><span role="status">{model.profile.status ?? ''}</span><Button label="Reset" kind="ghost" size="compact" onclick={() => emit({ type: 'reset-profile' })} /><Button label="Copy report" kind="ghost" size="compact" onclick={() => emit({ type: 'copy-profile' })} /></div>
    </section>
  {/if}
{:else if page === 'painting'}
  <div class="colour-order">
    <label for="colour-navigation-order">Middle-click colour order<small>Visits remaining pixels only inside the template intersecting the viewport centre; nearest is used only in empty space.</small></label>
    <select class="caelestis-select" id="colour-navigation-order" aria-label="Middle-click colour order" value={model.colourNavigationOrder} onchange={(event) => emit({ type: 'set-colour-navigation-order', value: event.currentTarget.value as SettingsModel['colourNavigationOrder'] })}><option value="unpainted-first">Unpainted, then mismatched</option><option value="mismatched-first">Mismatched, then unpainted</option></select>
  </div>
  <nav class="nav-list">{@render navRow('danger', 'warning', dangerSummary, true)}</nav>
{:else if page === 'keyboard'}
  <div class="keyboard-actions">
    <p class="subtle">Select a key, then press the new one. A key already in use moves to the action you chose.</p>
    <Button label="Reset" title="Reset all shortcuts to their defaults" kind="ghost" size="compact" disabled={!model.shortcuts.customised} onclick={() => emit({ type: 'reset-shortcut-bindings' })} />
  </div>
  {#each SHORTCUT_CATEGORIES as category}
    <section class="shortcut-group" aria-label={`${category} shortcuts`}>
      <h3>{category}</h3>
      {#each SHORTCUT_ACTIONS.filter((action) => action.category === category) as action (action.id)}
        {@const bindings = model.shortcuts.bindings[action.id]}
        {@const isRecording = recording === action.id}
        {@const inert = action.simulated !== undefined && 'inert' in action.simulated && !simulatedInputOn(model.simulatedInput, action.simulated.id)}
        <div class="shortcut-row" class:inert>
          <span class="shortcut-label">{action.label}</span>
          <button
            type="button"
            class="shortcut-key caelestis-bevel"
            class:recording={isRecording}
            data-caelestis-shortcut={action.id}
            disabled={inert}
            aria-label={keyControlName(action.label, action.id)}
            data-caelestis-key-capture={isRecording ? '' : undefined}
            onclick={(event) => { recording = action.id; event.currentTarget.focus() }}
            onkeydown={(event) => recordKey(event, action.id)}
            onblur={() => { if (recording === action.id) recording = null }}
          >
            {#if isRecording}<span class="shortcut-prompt">Press a key…</span>
            {:else if bindings.length === 0}<span class="shortcut-unset">Not set</span>
            {:else}{#each bindings as binding, index}{#if index > 0}<span class="shortcut-or">or</span>{/if}<kbd>{keyBindingLabel(binding, model.shortcuts.platform)}</kbd>{/each}{/if}
          </button>
          <span class="shortcut-clear" class:hidden={bindings.length === 0 || isRecording}><Button label={`Remove the key for ${action.label}`} kind="ghost" size="compact" iconOnly disabled={inert} onclick={() => emit({ type: 'set-shortcut-binding', id: action.id, binding: null })}><Icon name="close" /></Button></span>
        </div>
      {/each}
    </section>
  {/each}
  <p class="subtle shortcut-status" role="status">{shortcutStatus}</p>
{/if}
{/snippet}

<style>
  .settings { display: grid; flex: 1; min-block-size: 0; color: var(--caelestis-text); font: 400 0.875rem/1.35 var(--caelestis-font); }
  /* Outgoing and incoming pages share one grid cell, so the slide never shifts layout. */
  .settings-page { grid-area: 1 / 1; min-block-size: 0; overflow-y: auto; padding-block-end: 0.75rem; }
  .page-head { display: flex; align-items: center; gap: 0.25rem; padding: 0.5rem var(--caelestis-content-inset, 1rem) 0.25rem calc(var(--caelestis-content-inset, 1rem) - 0.5rem); }
  .page-head h3 { margin: 0; font: 700 1rem/1.25 var(--caelestis-font); }
  .nav-list { display: flex; flex-direction: column; padding-block: 0.5rem; }
  .nav-row { display: flex; inline-size: 100%; align-items: center; gap: 0.75rem; min-block-size: 3rem; padding: 0.25rem var(--caelestis-content-inset, 1rem); border: 0; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  @media (hover: hover) { .nav-row:hover, .server-head:hover { background: color-mix(in oklab, var(--caelestis-text) 6%, transparent); } }
  .nav-row:focus-visible, .server-head:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: -2px; }
  .nav-row.danger { color: var(--caelestis-danger); }
  .chip { display: grid; flex: 0 0 auto; place-items: center; inline-size: 1.75rem; block-size: 1.75rem; border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); }
  .nav-label { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .nav-summary, .muted { flex: 0 1 auto; min-inline-size: 0; overflow: hidden; color: var(--caelestis-muted-text); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }
  .chevron { display: grid; flex: 0 0 auto; place-items: center; color: var(--caelestis-muted-text); }
  .keyboard-actions { display: flex; align-items: center; gap: 0.5rem; padding-inline-end: var(--caelestis-content-inset, 1rem); }
  .keyboard-actions .subtle { flex: 1; }
  .connect, .token-row { display: flex; gap: 0.5rem; padding: 0 var(--caelestis-content-inset, 1rem); }
  input { min-inline-size: 0; block-size: 2rem; border: var(--caelestis-border-width) solid color-mix(in oklab, var(--caelestis-text) 20%, transparent); border-radius: var(--caelestis-radius); background: var(--caelestis-surface); color: inherit; box-shadow: 0 1px color-mix(in oklab, var(--caelestis-text) 10%, transparent) inset; font: inherit; }
  input { flex: 1; padding-inline: 0.6rem; }
  .colour-order { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: 0.5rem var(--caelestis-content-inset, 1rem); }
  .colour-order label { flex: 1 1 15rem; min-inline-size: 0; }
  .colour-order small { display: block; color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .colour-order select { flex: 1 1 17rem; inline-size: 100%; max-inline-size: min(100%, 20rem); }
  .message, .subtle { margin: 0.3rem var(--caelestis-content-inset, 1rem); color: var(--caelestis-muted-text); font-size: 0.72rem; }
  .servers { display: flex; flex-direction: column; }
  .server { padding: 0.35rem var(--caelestis-content-inset, 1rem); }
  .server-head { display: flex; inline-size: 100%; align-items: center; gap: 0.5rem; min-block-size: 2rem; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .server-name { min-inline-size: 0; flex: 1; overflow: hidden; text-align: start; text-overflow: ellipsis; white-space: nowrap; }
  .server-version { flex: 0 1 auto; min-inline-size: 0; max-inline-size: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--caelestis-muted-text); font-size: 0.7rem; }
  .transfer { display: flex; flex-wrap: wrap; gap: 0.5rem; padding: 0.35rem var(--caelestis-content-inset, 1rem); }
  .subtle.warn { color: var(--caelestis-warning); }
  .badge { padding: 0.15rem 0.4rem; border-radius: var(--caelestis-pill-radius); background: color-mix(in oklch, var(--caelestis-danger) 15%, transparent); color: var(--caelestis-danger); font-size: 0.65rem; }.badge.warning { background: color-mix(in oklch, var(--caelestis-warning) 18%, transparent); color: var(--caelestis-warning); }
  .server-body { display: flex; flex-direction: column; align-items: start; gap: 0.35rem; padding: 0.45rem var(--caelestis-content-inset, 1rem) 0.35rem; }
  .server-body > :global(*:not(button)) { align-self: stretch; }.server-body .token-row { padding: 0; }
  .access-tokens { margin-block-start: 0.35rem; }
  .access-tokens h3 { margin: 0 0 0.3rem; color: var(--caelestis-muted-text); font-size: 0.72rem; }
  .access-list { display: flex; flex-direction: column; }
  .access-token { display: flex; align-items: center; gap: 0.5rem; min-block-size: 2.4rem; padding-block: 0.2rem; }
  .access-copy { display: flex; min-inline-size: 0; flex: 1; flex-direction: column; }
  .access-copy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .access-copy small { color: var(--caelestis-muted-text); font-size: 0.7rem; }
  .token-note { margin-inline: 0; }
  .new-token { display: flex; flex-direction: column; gap: 0.25rem; margin-block-start: 0.5rem; }
  .new-token-row { display: flex; gap: 0.4rem; }
  .new-token-row select { inline-size: 6.5rem; flex: 0 0 auto; }
  .token-error { margin: 0; font-size: 0.72rem; }
  .error { color: var(--caelestis-danger); }
  .shortcut-group { padding: 0 var(--caelestis-content-inset, 1rem); }
  .shortcut-group h3 { margin: 0.5rem 0 0.15rem; color: var(--caelestis-muted-text); font-size: 0.72rem; }
  .shortcut-row { display: flex; align-items: center; gap: 0.5rem; min-block-size: 2.25rem; }
  .shortcut-label { flex: 1; min-inline-size: 0; }
  .shortcut-row.inert { opacity: 0.45; pointer-events: none; }
  .shortcut-key { display: inline-flex; min-inline-size: 5.5rem; block-size: 1.75rem; flex: 0 0 auto; align-items: center; justify-content: center; gap: 0.35rem; padding-inline: 0.5rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius, calc(0.7rem + 1px)); background: var(--caelestis-raised-surface); color: inherit; font: inherit; cursor: pointer; }
  .shortcut-key kbd { font: 700 0.75rem/1 var(--caelestis-mono-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace); }
  .shortcut-key.recording { border-color: var(--caelestis-primary); box-shadow: 0 0 0 2px color-mix(in oklab, var(--caelestis-primary) 35%, transparent); }
  .shortcut-or, .shortcut-unset, .shortcut-prompt { color: var(--caelestis-muted-text); font-size: 0.75rem; }
  .shortcut-clear { display: inline-flex; flex: 0 0 auto; }
  .shortcut-clear.hidden { visibility: hidden; }
  .shortcut-status { min-block-size: 1rem; }
  .shortcut-key:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  .profile { margin: 0.35rem var(--caelestis-content-inset, 1rem); padding: 0.65rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); }
  .metric { display: flex; justify-content: space-between; gap: 1rem; padding-block: 0.15rem; font-size: 0.72rem; }.metric span { color: var(--caelestis-muted-text); }.metric strong { font-variant-numeric: tabular-nums; }
  .profile-actions { display: flex; align-items: center; justify-content: flex-end; gap: 0.35rem; margin-block-start: 0.5rem; }.profile-actions span { margin-inline-end: auto; color: var(--caelestis-muted-text); font-size: 0.72rem; }
  input:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }
  @media (pointer: coarse) { input { font-size: 1rem; } }
</style>
