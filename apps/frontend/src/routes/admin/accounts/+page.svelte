<script lang="ts">
import * as m from '@caelestis/i18n/messages'
import type { AccountLinkKind, AccountSummary, LinkedAccountsResponse } from '@caelestis/shared'
import { untrack } from 'svelte'
import { ApiError, getLinkedAccounts } from '#lib/api/client.js'
import ConnectDialog from '#lib/components/ConnectDialog.svelte'
import { useApp } from '#lib/state/app.svelte.js'
import { formatTime } from '#lib/time-format.js'

type View =
  | { readonly state: 'loading' }
  | { readonly state: 'locked' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'ready'; readonly data: LinkedAccountsResponse }

/** Hashes are long; their first characters tell groups apart on screen. */
const HASH_LABEL_LENGTH = 6

const KIND_TITLES: Record<AccountLinkKind, string> = {
  browser: m.accounts_same_browser(),
  ip: m.accounts_same_network(),
  machine: m.accounts_same_machine(),
}

const app = useApp()

let view = $state<View>({ state: 'loading' })
let connectOpen = $state(false)
let query = $state('')
let accountList = $state<HTMLElement>()

/** Bumped per load, so an older connection's answer never shows. */
let generation = 0

const load = async (): Promise<void> => {
  const current = ++generation
  view = { state: 'loading' }
  try {
    const data = await getLinkedAccounts()
    if (current === generation) view = { state: 'ready', data }
  } catch (error) {
    if (current !== generation) return
    view =
      error instanceof ApiError && (error.status === 401 || error.status === 403)
        ? { state: 'locked' }
        : { state: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

// The report belongs to the current server and token. Any dialog that changes them saves them and
// reconnects the app, so read the report again, for the new connection, the moment that starts.
$effect(() => {
  void app.connection
  untrack(load)
})

const data = $derived(view.state === 'ready' ? view.data : null)
const names = $derived(
  new Map((data?.accounts ?? []).map((account) => [account.wplaceUserId, account.displayName])),
)
const linkKinds = $derived(
  (['browser', 'ip', 'machine'] as const)
    .map((kind) => ({ kind, links: (data?.links ?? []).filter((link) => link.kind === kind) }))
    .filter((group) => group.links.length > 0),
)

const matches = (account: AccountSummary, needle: string): boolean =>
  account.displayName.toLowerCase().includes(needle) ||
  String(account.wplaceUserId).includes(needle.replace(/^#/, ''))

const accounts = $derived.by(() => {
  const needle = query.trim().toLowerCase()
  const all = data?.accounts ?? []
  return needle === '' ? all : all.filter((account) => matches(account, needle))
})

const showAccount = (id: number): void => {
  query = String(id)
  accountList?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

const hashLabel = (hash: string): string => hash.slice(0, HASH_LABEL_LENGTH)

</script>

<svelte:head>
  <title>{m.accounts_title()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <h1 class="text-xl font-semibold">{m.accounts_title()}</h1>

  {#if view.state === 'loading'}
    <div class="flex flex-col gap-4" aria-busy="true">
      <div class="skeleton h-32 w-full rounded-2xl"></div>
      <div class="skeleton h-64 w-full rounded-2xl"></div>
    </div>
  {:else if view.state === 'locked'}
    <section class="pixel-card flex flex-col items-start gap-3 bg-base-100 p-4">
      <p>{m.accounts_needs_admin()}</p>
      <button class="btn btn-primary btn-sm" onclick={() => (connectOpen = true)}>
        {m.accounts_enter_token()}
      </button>
    </section>
  {:else if view.state === 'failed'}
    <div class="alert alert-error">
      <span>{m.accounts_load_failed({ reason: view.message })}</span>
      <button class="btn btn-sm" onclick={load}>{m.common_retry()}</button>
    </div>
  {:else if data !== null}
    <section class="pixel-card flex flex-col gap-4 bg-base-100 p-4" aria-labelledby="links-heading">
      <h2 id="links-heading" class="font-semibold">{m.accounts_shared()}</h2>
      {#if linkKinds.length === 0}
        <p class="text-sm text-base-content/60">{m.accounts_none_shared()}</p>
      {/if}
      {#each linkKinds as group (group.kind)}
        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-medium text-base-content/70">{KIND_TITLES[group.kind]}</h3>
          <ul class="flex flex-col divide-y divide-base-300">
            {#each group.links as link (link.key)}
              <li class="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-baseline sm:gap-4">
                {#if group.kind === 'machine'}
                  <span class="min-w-0 text-xs break-words text-base-content/60 sm:w-80 sm:shrink-0">{link.key}</span>
                {:else}
                  <code class="text-xs text-base-content/60 sm:w-80 sm:shrink-0">{hashLabel(link.key)}</code>
                {/if}
                <span class="flex flex-wrap gap-x-3 gap-y-1">
                  {#each link.wplaceUserIds as id (id)}
                    <button class="link link-hover text-left text-sm break-all" onclick={() => showAccount(id)}>
                      <span class="font-medium">{names.get(id) || m.accounts_user_fallback({ id })}</span>
                      <span class="text-xs text-base-content/40 tabular-nums">#{id}</span>
                    </button>
                  {/each}
                </span>
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </section>

    <section
      bind:this={accountList}
      class="pixel-card flex scroll-mt-20 flex-col gap-3 bg-base-100 p-4"
      aria-labelledby="accounts-heading"
    >
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="accounts-heading" class="font-semibold">
          {m.accounts_heading()} <span class="text-sm font-normal text-base-content/50 tabular-nums">{data.accounts.length.toLocaleString()}</span>
        </h2>
        <label class="input input-sm w-full sm:w-64">
          <span class="sr-only">{m.accounts_search()}</span>
          <input type="search" class="text-base sm:text-sm" placeholder={m.accounts_search_placeholder()} bind:value={query} />
        </label>
      </div>

      {#if data.accounts.length === 0}
        <p class="text-sm text-base-content/60">{m.accounts_none()}</p>
      {:else if accounts.length === 0}
        <p class="text-sm text-base-content/60">{m.accounts_no_match({ query })}</p>
      {/if}

      <ul class="flex flex-col divide-y divide-base-300">
        {#each accounts as account (account.wplaceUserId)}
          <li>
            <details class="group py-2" open={accounts.length === 1}>
              <summary class="flex cursor-pointer flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-sm">
                <span class="font-medium">{account.displayName || m.accounts_user_fallback({ id: account.wplaceUserId })}</span>
                <span class="text-xs text-base-content/40 tabular-nums">#{account.wplaceUserId}</span>
                <span class="ml-auto text-xs text-base-content/60">
                  {m.accounts_devices({ count: account.devices.length })} · {formatTime((account.devices[0]?.lastSeen ?? 0) / 1000)}
                </span>
              </summary>
              <ul class="mt-2 flex flex-col gap-2">
                {#each account.devices as device (`${device.browserHash}:${device.ipHash}`)}
                  <li class="flex flex-col gap-1 rounded-lg bg-base-200/60 p-3 text-xs">
                    <span class="flex flex-wrap gap-x-4 gap-y-1">
                      <span>{m.accounts_network()} <code class="text-base-content/70">{device.ipHash === null ? m.accounts_unknown() : hashLabel(device.ipHash)}</code></span>
                      <span>{m.accounts_browser()} <code class="text-base-content/70">{hashLabel(device.browserHash)}</code></span>
                      <span class="tabular-nums">{m.accounts_connections({ count: device.connections })}</span>
                      <span>{formatTime(device.firstSeen / 1000)} – {formatTime(device.lastSeen / 1000)}</span>
                    </span>
                    <span class="break-words text-base-content/60">
                      {[device.userAgent, device.secChUa, device.secChUaPlatform, device.secChUaMobile, device.acceptLanguage]
                        .filter((part) => part !== null)
                        .join(' · ') || m.accounts_no_machine_info()}
                    </span>
                  </li>
                {/each}
              </ul>
            </details>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<ConnectDialog bind:open={connectOpen} />
