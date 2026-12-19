<script lang="ts">
import * as m from '@caelestis/i18n/messages'
import type { TreeFolder } from '@caelestis/shared'
import { Icon, ProgressMeter } from '@caelestis/ui'
import FolderSection from '#lib/components/FolderSection.svelte'
import TemplateCard from '#lib/components/TemplateCard.svelte'
import { resolve } from '$app/paths'
import { Collapsible } from 'bits-ui'

let { folder, depth = 0 }: { folder: TreeFolder; depth?: number } = $props()

// svelte-ignore state_referenced_locally -- the initial value is the point: top levels start
// open, deeper ones closed, and the user's toggling owns the state from there.
let open = $state(depth < 2)
</script>

<Collapsible.Root bind:open>
  <section class="pixel-card bg-base-100">
    <div class="flex items-center gap-2 p-3">
      <Collapsible.Trigger
        class="flex size-6 shrink-0 items-center justify-center rounded-lg hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-primary"
        aria-label={open
          ? m.folder_collapse({ name: folder.node.name })
          : m.folder_expand({ name: folder.node.name })}
      >
        <Icon name="chevronRight" class="size-4.5 text-base-content/50 transition-transform {open ? 'rotate-90' : ''}" />
      </Collapsible.Trigger>
      <a
        href={resolve('/folder/[id]', { id: folder.node.id })}
        class="flex min-w-0 flex-1 items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
        title={m.folder_stats_title({ name: folder.node.name })}
      >
        <Icon name="folder" class="size-4.5 shrink-0 text-accent" />
        <span class="truncate font-semibold hover:text-primary">{folder.node.name}</span>
        <span class="shrink-0 text-xs tabular-nums text-base-content/50">
          {m.folder_template_count({ count: folder.templateCount })}
        </span>
      </a>
      {#if folder.progress.total > 0}
        <div class="hidden w-56 sm:block">
          <ProgressMeter progress={folder.progress} size="sm" />
        </div>
      {/if}
    </div>
    <Collapsible.Content>
      <div class="flex flex-col gap-3 border-t-[1.5px] border-base-300 p-3">
        {#if folder.templates.length > 0}
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {#each folder.templates as entry (entry.template.id)}
              <TemplateCard {entry} />
            {/each}
          </div>
        {/if}
        {#each folder.folders as child (child.node.id)}
          <FolderSection folder={child} depth={depth + 1} />
        {/each}
        {#if folder.templates.length === 0 && folder.folders.length === 0}
          <p class="py-2 text-center text-sm text-base-content/50">{m.folder_empty()}</p>
        {/if}
      </div>
    </Collapsible.Content>
  </section>
</Collapsible.Root>
