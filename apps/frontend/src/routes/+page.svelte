<script lang="ts">
import FolderSection from '#lib/components/FolderSection.svelte'
import HomeCopy from '#lib/components/HomeCopy.svelte'
import TemplateCard from '#lib/components/TemplateCard.svelte'
import { HOME_HEADING, pageTitle } from '#lib/server-info.js'
import { useApp } from '#lib/state/app.svelte.js'

const app = useApp()
const tree = $derived(app.tree)
const homeCopy = $derived(app.server?.homeCopy)
const serverName = $derived(app.server?.name ?? 'Caelestis')
const activeAlarms = $derived([...app.alarms.values()])
const sustainedAlarms = $derived(
  activeAlarms.filter((alarm) => alarm.kind === 'sustained-griefing').length,
)
</script>

<svelte:head>
  <title>{pageTitle(app.server?.name, HOME_HEADING)}</title>
</svelte:head>

<h1 class="mb-4 text-2xl font-bold">{HOME_HEADING}</h1>

{#if app.error !== null}
  <div class="alert alert-error">
    <span>Could not reach the template server. {app.error}</span>
    <button class="btn btn-sm" onclick={() => app.load()}>Retry</button>
  </div>
{:else if tree === null}
  <div class="flex flex-col gap-4">
    <div class="skeleton h-40 w-full rounded-2xl"></div>
    <div class="skeleton h-40 w-full rounded-2xl"></div>
  </div>
{:else}
  <div class="flex flex-col gap-4">
    {#if homeCopy !== undefined}
      <section
        class="pixel-card bg-base-100 p-4"
        aria-label={`About ${serverName}`}
      >
        <HomeCopy copy={homeCopy} />
      </section>
    {/if}
    {#if activeAlarms.length > 0}
      <div class="alert alert-error" role="status">
        <span>
          {activeAlarms.length} active {activeAlarms.length === 1 ? 'template warning' : 'template warnings'}{#if sustainedAlarms > 0}
            · {sustainedAlarms} sustained {sustainedAlarms === 1 ? 'griefing alarm' : 'griefing alarms'}{/if}
        </span>
      </div>
    {/if}
    {#each tree.folders as folder (folder.node.id)}
      <FolderSection {folder} />
    {/each}

    {#if tree.templates.length > 0}
      <section class="pixel-card bg-base-100 p-3">
        <h2 class="px-1 pb-3 font-semibold">Ungrouped templates</h2>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {#each tree.templates as entry (entry.template.id)}
            <TemplateCard {entry} />
          {/each}
        </div>
      </section>
    {/if}

    {#if tree.templateCount === 0}
      <div class="rounded-2xl border-[1.5px] border-dashed border-base-300 p-10 text-center text-base-content/60">
        <p class="font-semibold">No templates yet</p>
        <p class="mt-1 text-sm">
          Upload templates in the userscript. Their canvas progress will appear here.
        </p>
      </div>
    {/if}
  </div>
{/if}
