<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Icon, TemplateState } from '@caelestis/ui'
  import { formatTime } from '#lib/time-format.js'
  import { MAX_SPEED, MIN_SPEED, speedToFit } from '#lib/timelapse.js'
  import { MUSEUM, type TimelapsePlayer } from '#lib/timelapse-player.svelte.js'
  import { untrack } from 'svelte'

  let {
    player,
    label,
  }: {
    player: TimelapsePlayer
    /** Names the artwork for the map's accessible label. */
    label: string
  } = $props()
  const uid = $props.id()

  const frozen = $derived(player.templates.every((template) => template.timelapseFrozen))
  const ready = $derived(player.status === 'ready')
  const failed = $derived(player.status === 'unreachable' || player.status === 'unsupported')

  /** Web map levels a zoom button moves by: half as large again. */
  const ZOOM_STEP = Math.log2(1.5)

  let map = $state<HTMLDivElement | null>(null)
  /** Set once the map first nears the viewport; the museum loads nothing before that. */
  let seen = $state(false)
  $effect(() => {
    if (map === null || seen) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) seen = true
      },
      { rootMargin: '200px' },
    )
    observer.observe(map)
    return () => observer.disconnect()
  })

  const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const
  /** Presets that play the whole recorded history in a fixed time, whatever its length. */
  const HISTORY_FITS = [
    { label: m.timelapse_fit_seconds({ seconds: 10 }), ms: 10_000 },
    { label: m.timelapse_fit_seconds({ seconds: 30 }), ms: 30_000 },
    { label: m.timelapse_fit_minutes({ minutes: 1 }), ms: 60_000 },
  ]
  const fits = $derived(
    HISTORY_FITS.flatMap(({ label, ms }) => {
      const speed = speedToFit(player.span, ms)
      return speed === null ? [] : [{ label, speed }]
    }),
  )

  const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 })
  const formatSpeed = (speed: number): string => `${compact.format(speed)}×`
</script>

<section class="overflow-hidden pixel-card bg-base-100">
  <div bind:this={map} class={['relative h-[28rem] w-full', !failed && 'bg-base-200']}>
    {#if failed}
      <div class="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-sm" role="alert">
        {#if player.status === 'unsupported'}
          <p>{m.timelapse_needs_graphics()}</p>
        {:else}
          <p>{m.timelapse_unreachable()}</p>
          <button class="btn btn-sm btn-outline" onclick={player.retry}>{m.timelapse_retry()}</button>
        {/if}
      </div>
    {:else}
      {#if seen && player.period !== undefined}
        <!-- The address opens the frame; later changes reach it as messages. -->
        <iframe
          src={untrack(() => player.src)}
          title={m.viewer_label({ label })}
          class="absolute inset-0 h-full w-full"
          {@attach player.connect}
        ></iframe>
      {/if}
      {#if ready}
        <div class="absolute end-2 top-2 flex flex-col gap-1">
          <button class="btn btn-xs btn-circle border-base-300 bg-base-100/90" aria-label={m.viewer_zoom_in()} onclick={() => player.zoomBy(ZOOM_STEP)}>
            <Icon name="add" class="size-4.5" />
          </button>
          <button class="btn btn-xs btn-circle border-base-300 bg-base-100/90" aria-label={m.viewer_zoom_out()} onclick={() => player.zoomBy(-ZOOM_STEP)}>
            <Icon name="remove" class="size-4.5" />
          </button>
          <button class="btn btn-xs btn-circle border-base-300 bg-base-100/90" aria-label={m.viewer_fit()} onclick={() => player.fit()}>
            <Icon name="fitScreen" class="size-4.5" />
          </button>
        </div>
      {:else}
        <!-- Covers the frame, which draws in its own theme until it hears of the dashboard's. -->
        <div class="skeleton absolute inset-0"></div>
      {/if}
    {/if}
  </div>

  {#if !failed}
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-t-[1.5px] border-base-300 px-4 py-3">
      <span class="shrink-0 text-sm text-base-content/70">{m.timelapse_overlay()}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={player.overlayAlpha}
        oninput={(event) => player.setOverlayAlpha(event.currentTarget.valueAsNumber)}
        class="slider max-w-44 min-w-24 flex-1"
        style:--fill="{player.overlayAlpha * 100}%"
        aria-label={m.timelapse_overlay_opacity()}
      />
      <span class="w-9 text-end text-xs tabular-nums text-base-content/50">
        {Math.round(player.overlayAlpha * 100)}%
      </span>
      <a href={MUSEUM} target="_blank" rel="noreferrer" class="link ms-auto text-xs text-base-content/70 link-hover">
        {m.timelapse_museum()}
      </a>
    </div>

    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-t-[1.5px] border-base-300 px-4 py-3">
      {#if !ready}
        <div class="skeleton h-6 w-full"></div>
      {:else}
        <button
          class="btn btn-sm btn-circle btn-primary"
          onclick={() => player.toggle()}
          aria-label={player.playing ? m.timelapse_pause() : m.timelapse_play()}
        >
          {#if player.playing}<Icon name="pause" class="size-4.5" />{:else}<Icon name="play" class="size-4.5" />{/if}
        </button>
        <div class="dropdown dropdown-top group">
          <button
            tabindex="0"
            class="btn btn-sm btn-ghost min-w-14 tabular-nums"
            aria-label={m.timelapse_speed_current({ speed: formatSpeed(player.speed) })}
          >
            {formatSpeed(player.speed)}
          </button>
          <div
            class="caelestis-menu dropdown-content pointer-events-none z-20 mb-1 flex w-64 flex-col gap-3 group-focus-within:pointer-events-auto"
          >
            <label class="input input-sm w-full text-base tabular-nums sm:text-sm">
              <!-- Commit on change, not input, so clearing the field to type a new value keeps playing. -->
              <input
                type="number"
                inputmode="decimal"
                min={MIN_SPEED}
                max={MAX_SPEED}
                step="any"
                value={player.speed}
                onchange={(event) => {
                  player.setSpeed(event.currentTarget.valueAsNumber)
                  event.currentTarget.value = String(player.speed)
                }}
                aria-label={m.timelapse_speed()}
              />
              <span class="text-base-content/70">×</span>
            </label>
            <div class="grid grid-cols-4 gap-1">
              {#each SPEED_PRESETS as preset (preset)}
                <button
                  class="btn btn-xs {player.speed === preset ? 'btn-primary' : 'btn-ghost'} tabular-nums"
                  onclick={() => player.setSpeed(preset)}
                >
                  {formatSpeed(preset)}
                </button>
              {/each}
            </div>
            {#if fits.length > 0}
              <div class="flex flex-col gap-1" role="group" aria-labelledby="{uid}-fits">
                <span id="{uid}-fits" class="text-xs text-base-content/70">{m.timelapse_whole_history()}</span>
                <div class="grid grid-cols-3 gap-1">
                  {#each fits as fit (fit.label)}
                    <button
                      class="btn btn-xs {player.speed === fit.speed ? 'btn-primary' : 'btn-ghost'}"
                      title={formatSpeed(fit.speed)}
                      onclick={() => player.setSpeed(fit.speed)}
                    >
                      {fit.label}
                    </button>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={player.transport.steps}
          step={1}
          value={player.transport.toStep(player.playhead)}
          oninput={(event) =>
            player.seekTo(player.transport.toTime(event.currentTarget.valueAsNumber))}
          class="slider min-w-40 flex-1"
          style:--fill="{(player.transport.toStep(player.playhead) / player.transport.steps) * 100}%"
          aria-label={m.timelapse_position()}
          aria-valuetext={formatTime(player.shownTime)}
          data-playhead={player.playhead}
        />
        <span class="w-32 shrink-0 text-end text-xs tabular-nums text-base-content/70">
          {formatTime(player.shownTime)}
        </span>
      {/if}
    </div>
  {/if}
  {#if frozen}
    <div class="border-t-[1.5px] border-base-300 px-4 py-2">
      <TemplateState compact frozen />
    </div>
  {/if}
</section>

<style>
  /*
   * A thin track filled to --fill with a small outlined thumb, both with the pixel corners every
   * rounded-full shape takes. Chromium has no fill pseudo-element, so the fill is a gradient.
   */
  .slider {
    --track: 0.375rem;
    --thumb: 0.75rem;
    appearance: none;
    block-size: var(--thumb);
    background: transparent;
  }
  .slider:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
  /* Chromium draws the thumb inside the track, so clipping the track would hide the thumb. */
  .slider::-webkit-slider-runnable-track {
    block-size: var(--track);
    background: linear-gradient(to right, var(--color-primary) var(--fill), var(--color-base-300) var(--fill));
  }
  .slider::-moz-range-track {
    block-size: var(--track);
    background: linear-gradient(to right, var(--color-primary) var(--fill), var(--color-base-300) var(--fill));
    clip-path: var(--pixel-corners-xs);
  }
  .slider::-webkit-slider-thumb {
    appearance: none;
    box-sizing: border-box;
    inline-size: var(--thumb);
    block-size: var(--thumb);
    margin-block-start: calc((var(--track) - var(--thumb)) / 2);
    border: 1px solid var(--color-primary);
    background: white;
    clip-path: var(--pixel-corners-xs);
  }
  .slider::-moz-range-thumb {
    box-sizing: border-box;
    inline-size: var(--thumb);
    block-size: var(--thumb);
    border: 1px solid var(--color-primary);
    border-radius: 0;
    background: white;
    clip-path: var(--pixel-corners-xs);
  }
</style>
