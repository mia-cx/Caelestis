<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Sentence, slot } from '@caelestis/ui/sentence'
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
  title={m.legal_seo_title({ title: shown.title })}
  description={m.legal_seo_description({ title: shown.title.toLowerCase(), summary: shown.summary })}
  path={isCurrent ? currentPath : versionPath(shown.version)}
/>

<article class="mx-auto flex max-w-[48rem] flex-col gap-6 px-4 py-12 sm:px-8">
  <h1 class="text-xl">{shown.title}</h1>
  {#snippet current()}<a href={currentPath}>{m.legal_current({ title: shown.title.toLowerCase() })}</a>{/snippet}
  {#if isCurrent}
    <p class="text-muted">{m.legal_in_effect({ date: formatVersion(shown.version) })}</p>
  {:else if upcoming}
    <p class="text-muted">
      <Sentence text={m.legal_upcoming({ date: formatVersion(shown.version), current: slot('current') })} elements={{ current }} />
    </p>
  {:else}
    <p class="text-muted">
      <Sentence text={m.legal_replaced({ date: formatVersion(shown.version), current: slot('current') })} elements={{ current }} />
    </p>
  {/if}

  <div class="page-prose">
    {@html shown.html}
  </div>

  {#if policy.versions.length > 1}
    <section class="flex flex-col gap-4 border-t-[length:var(--ui-px)] border-rule pt-6">
      <h2 class="text-lg">{m.legal_versions()}</h2>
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
