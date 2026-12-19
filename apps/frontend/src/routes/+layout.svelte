<script lang="ts" module>
import { useIconSet } from '@caelestis/ui'

// The dashboard sits on a pixel grid; the userscript keeps Material Symbols over Wplace.
useIconSet('pixel')
</script>

<script lang="ts">
import * as m from '@caelestis/i18n/messages'
import { Icon, MenuStyles, ThemeDefaults } from '@caelestis/ui'
import { resolve } from '$app/paths'
import { page } from '$app/state'
import { onMount, untrack } from 'svelte'
import {
  readToken,
  serverAssetUrl,
  serverUrlIsConfigured,
  usesServerReadProxy,
} from '#lib/api/client.js'
import ConnectDialog from '#lib/components/ConnectDialog.svelte'
import { STORAGE_KEYS, THEMES } from '#lib/deployment.js'
import { pageTitle } from '#lib/server-info.js'
import SocialMetadata from '#lib/components/SocialMetadata.svelte'
import { provideApp } from '#lib/state/app.svelte.js'
import '../app.css'
import type { LayoutProps } from './$types'

const REPO_URL = 'https://github.com/mia-cx/Caelestis'
/** Caelestis's own site, which offers the extension for each browser and the userscript. */
const INSTALL_URL = 'https://caelest.is'

let { children, data }: LayoutProps = $props()

const app = untrack(() => provideApp(data.bootstrap))

// Link previews describe the document a crawler requested. The layout load does not rerun on
// client navigation, so they leave the head once the page no longer matches them.
const socialIsCurrent = $derived(new URL(data.social.url).pathname === page.url.pathname)

let connectOpen = $state(false)

onMount(() => {
  app.startLive()
  // SSR supplied the public read model. A browser-held credential may upgrade it to admin.
  if (
    readToken() !== null ||
    !usesServerReadProxy() ||
    data.bootstrap.needsRecovery ||
    app.manifest === null
  ) {
    void app.load()
  }
  return () => app.stopLive()
})

$effect(() => {
  if (app.authRequired) connectOpen = true
})

// The header shows the operator's logo image when they uploaded one and it loads, their logo text
// when they set one, and the server name otherwise. A broken image drops back to text.
const logoText = $derived(app.server?.logoText ?? app.server?.name ?? 'Caelestis')
const logoImage = $derived(app.server?.logoImage)
let logoBroken = $state<string | null>(null)
const logoSrc = $derived(
  logoImage === undefined || logoBroken === logoImage.etag
    ? null
    : serverAssetUrl('logo', logoImage),
)

const toggleTheme = (): void => {
  const current =
    document.documentElement.dataset.theme ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? THEMES.dark : THEMES.light)
  const next = current === THEMES.dark ? THEMES.light : THEMES.dark
  document.documentElement.dataset.theme = next
  localStorage.setItem(STORAGE_KEYS.theme, next)
}
</script>

{#if socialIsCurrent}
  <SocialMetadata metadata={data.social} />
{/if}

<!-- Menus anywhere on the page, from the shared UI and the site alike, take these styles. -->
<ThemeDefaults />
<MenuStyles />

<svelte:head>
  <title>{pageTitle(app.server?.name)}</title>
</svelte:head>

<div class="flex min-h-dvh flex-col">
  <header class="sticky top-0 z-20 border-b-[1.5px] border-base-300 bg-base-100">
    <div class="container mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-4">
      <a href={resolve('/')} class="flex min-w-0 items-center gap-2" aria-label={m.dashboard_home({ name: logoText })}>
        {#if logoSrc !== null}
          <img
            src={logoSrc}
            alt={logoText}
            class="h-8 max-w-[min(12rem,50vw)] object-contain"
            decoding="async"
            onerror={() => (logoBroken = logoImage?.etag ?? null)}
          />
        {:else}
          <span class="font-logo text-primary">{logoText}</span>
        {/if}
      </a>

      <div class="flex-1"></div>

      {#if app.server?.discordInviteUrl !== undefined}
        <a
          href={app.server.discordInviteUrl}
          target="_blank"
          rel="noreferrer"
          class="btn btn-sm btn-primary gap-1.5 rounded-lg"
          title={m.dashboard_join_discord_title({ server: app.server.name })}
        >
          <Icon name="discord" class="size-4.5" />
          <span class="max-sm:hidden">{m.dashboard_join_discord()}</span>
        </a>
      {/if}

      <a
        href={INSTALL_URL}
        target="_blank"
        rel="noreferrer"
        class="btn btn-sm btn-outline gap-1.5 rounded-lg"
        title={m.dashboard_install_title()}
      >
        <Icon name="extension" class="size-4.5" />
        <span class="max-sm:hidden">{m.dashboard_install()}</span>
      </a>

      <button class="btn btn-sm btn-ghost btn-circle" onclick={toggleTheme} aria-label={m.dashboard_toggle_theme()}>
        <Icon name="lightMode" class="size-4.5 hidden theme-dark:block" />
        <Icon name="darkMode" class="size-4.5 theme-dark:hidden" />
      </button>
    </div>
  </header>

  <main class="container mx-auto w-full max-w-6xl flex-1 px-4 py-6">
    {@render children()}
  </main>

  <footer class="border-t-[1.5px] border-base-300 py-4">
    <div class="container mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 text-xs text-base-content/50">
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" class="link link-hover">
        {m.dashboard_map_credit()}
      </a>
      <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
        {#if !serverUrlIsConfigured}
          <button class="link link-hover" onclick={() => (connectOpen = true)}>
            {app.server === null
              ? m.dashboard_connect()
              : m.dashboard_server({ server: app.server.name })}
          </button>
        {:else if app.server?.auth === 'access_token'}
          <button class="link link-hover" onclick={() => (connectOpen = true)}>{m.dashboard_access_token()}</button>
        {/if}
        {#if app.isAdmin}
          <a href={resolve('/admin/accounts')} class="link link-hover">{m.dashboard_linked_accounts()}</a>
        {/if}
        <a href={REPO_URL} target="_blank" rel="noreferrer" class="link link-hover">{m.dashboard_source()}</a>
      </span>
    </div>
  </footer>
</div>

<ConnectDialog bind:open={connectOpen} />
