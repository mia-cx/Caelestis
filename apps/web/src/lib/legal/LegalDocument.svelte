<script lang="ts">
  import Seo from '#lib/Seo.svelte'
  import { formatVersion, type Policy, type PolicyVersion } from './policies.js'

  /** One version of a policy, with every version listed once there is more than one. */
  let { policy, shown }: { policy: Policy; shown: PolicyVersion } = $props()

  const currentPath = $derived(`/legal/${policy.slug}/`)
  const versionPath = (version: string) => `${currentPath}${version}/`
  const isCurrent = $derived(shown.version === policy.current.version)
  const upcoming = $derived(shown.version > policy.current.version)
</script>

<Seo
  title="{shown.title} · Caelestis"
  description="The Caelestis {shown.title.toLowerCase()}. {shown.summary}"
  path={isCurrent ? currentPath : versionPath(shown.version)}
/>

<article class="mx-auto flex max-w-[48rem] flex-col gap-6 px-4 py-12 sm:px-8">
  <h1 class="text-xl">{shown.title}</h1>
  {#if isCurrent}
    <p class="text-muted">In effect from {formatVersion(shown.version)}.</p>
  {:else if upcoming}
    <p class="text-muted">
      Takes effect on {formatVersion(shown.version)}. Until then, the
      <a href={currentPath}>current {shown.title.toLowerCase()}</a> applies.
    </p>
  {:else}
    <p class="text-muted">
      In effect from {formatVersion(shown.version)} until a newer version replaced it. Read the
      <a href={currentPath}>current {shown.title.toLowerCase()}</a>.
    </p>
  {/if}

  <div class="document-prose">
    {@html shown.html}
  </div>

  {#if policy.versions.length > 1}
    <section class="flex flex-col gap-4 border-t-[length:var(--ui-px)] border-rule pt-6">
      <h2 class="text-lg">Versions</h2>
      <ul class="flex flex-col gap-3">
        {#each policy.versions as version (version.version)}
          <li>
            {#if version.version === shown.version}
              <span>{formatVersion(version.version)}</span>
            {:else}
              <a href={version.version === policy.current.version ? currentPath : versionPath(version.version)}
                >{formatVersion(version.version)}</a
              >
            {/if}
            <span class="text-muted">{version.summary}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</article>
