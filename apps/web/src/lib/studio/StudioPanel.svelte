<script lang="ts">
  import type { StudioWindowId, TemplateStudioIntent } from '@caelestis/ui/studio'
  import { onMount } from 'svelte'
  import { loadElements } from '../demo/elements.js'
  import type { StudioScene } from './scene.svelte.js'

  /**
   * The template studio's own panels for the homepage's planet: Dither and Size over Palette and
   * Colour, as the studio's default layout tabs them. The bar, crop, effects and scopes stay out,
   * since the demo has nothing to save and no image to swap. Renders nothing until the extension's
   * elements load and a scene exists, so server rendering draws an empty slot.
   */
  let { scene, class: className = '' }: { scene: StudioScene | undefined; class?: string } =
    $props()

  const GROUPS: readonly (readonly StudioWindowId[])[] = [
    ['dither', 'dimensions'],
    ['palette', 'colour'],
  ]

  let ready = $state(false)
  onMount(() => {
    loadElements().then(() => (ready = true))
  })

  const intent = (event: CustomEvent<TemplateStudioIntent>) => scene?.handle(event.detail)
</script>

{#if ready && scene}
  <caelestis-studio-panels
    data-wheel-own
    data-caelestis-style="pixel"
    class="studio-panels {className}"
    model={scene.model}
    groups={GROUPS}
    oncaelestis-studio-panels-intent={intent}
  ></caelestis-studio-panels>
{/if}
