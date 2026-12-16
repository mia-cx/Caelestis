<script lang="ts">
  import { buildArchiveUrl, KYOTO_FRAMES, KYOTO_SPOT } from './data.js'

  type ExportKind = 'image' | 'animation'
  type ShareKind = 'link' | 'iframe'

  let kind = $state<ExportKind>('animation')
  let format = $state<'PNG' | 'WebP' | 'APNG' | 'GIF'>('APNG')
  let scale = $state<1 | 2 | 4>(2)
  let stamp = $state(true)
  let shareKind = $state<ShareKind>('link')
  let copied = $state(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const BASE_W = 480
  const BASE_H = 252
  const latest = KYOTO_FRAMES[KYOTO_FRAMES.length - 1]

  const formats = $derived(kind === 'image' ? (['PNG', 'WebP'] as const) : (['APNG', 'GIF'] as const))
  const outputWidth = $derived(BASE_W * scale)
  const outputHeight = $derived(BASE_H * scale)

  const shareUrl = $derived(
    kind === 'animation'
      ? buildArchiveUrl(KYOTO_SPOT, { t: '2026-12-15T14:00Z', span: '24h' })
      : buildArchiveUrl(KYOTO_SPOT, { t: latest.timestamp }),
  )
  const embedSrc = $derived(
    buildArchiveUrl(KYOTO_SPOT, {
      t: '2026-12-15T14:00Z',
      span: '24h',
      embed: true,
    }),
  )
  const snippet = $derived(
    shareKind === 'link'
      ? shareUrl
      : `<iframe src="${embedSrc}" width="800" height="494" style="border:0" loading="lazy"></iframe>`,
  )

  function pickKind(next: ExportKind) {
    kind = next
    format = next === 'image' ? 'PNG' : 'APNG'
  }

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(snippet)
      copied = true
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => (copied = false), 1500)
    } catch {
      copied = false
    }
  }
</script>

<div class="showcase">
  <div class="crop-stage">
    <img
      src={latest.src}
      alt="Kyoto Wplace canvas with an export selection box framing the central pixel grid"
      width="960"
      height="504"
      loading="lazy"
      class="crop-bg"
    />
    <div class="dim-mask" aria-hidden="true"></div>
    <div class="selection-box" aria-hidden="true">
      <span class="size-badge">{outputWidth} × {outputHeight} px · {format}</span>
      <span class="handle tl"></span>
      <span class="handle tr"></span>
      <span class="handle bl"></span>
      <span class="handle br"></span>
      {#if stamp}
        <span class="utc-stamp">{latest.utcLabel}</span>
      {/if}
    </div>
  </div>

  <div class="controls-col">
    <div class="control-row">
      <span class="field-label" id="export-kind-label">Format</span>
      <div class="seg-group" role="radiogroup" aria-labelledby="export-kind-label">
        <button
          type="button"
          role="radio"
          aria-checked={kind === 'image'}
          class:active={kind === 'image'}
          onclick={() => pickKind('image')}
        >
          Image
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={kind === 'animation'}
          class:active={kind === 'animation'}
          onclick={() => pickKind('animation')}
        >
          Animation
        </button>
      </div>
      <div class="seg-group" role="radiogroup" aria-label="File format">
        {#each formats as item (item)}
          <button
            type="button"
            role="radio"
            aria-checked={format === item}
            class:active={format === item}
            onclick={() => (format = item)}
          >
            {item}
          </button>
        {/each}
      </div>
    </div>

    <div class="control-row">
      <span class="field-label" id="export-scale-label">Pixel scale</span>
      <div class="seg-group" role="radiogroup" aria-labelledby="export-scale-label">
        {#each [1, 2, 4] as factor (factor)}
          <button
            type="button"
            role="radio"
            aria-checked={scale === factor}
            class:active={scale === factor}
            onclick={() => (scale = factor as 1 | 2 | 4)}
          >
            {factor}×
          </button>
        {/each}
      </div>

      <label class="stamp-toggle">
        <input type="checkbox" bind:checked={stamp} />
        <span>Burn UTC timestamp</span>
      </label>
    </div>

    <div class="share-box">
      <div class="share-head">
        <div class="seg-group" role="radiogroup" aria-label="Share snippet format">
          <button
            type="button"
            role="radio"
            aria-checked={shareKind === 'link'}
            class:active={shareKind === 'link'}
            onclick={() => {
              shareKind = 'link'
              copied = false
            }}
          >
            Permalink
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={shareKind === 'iframe'}
            class:active={shareKind === 'iframe'}
            onclick={() => {
              shareKind = 'iframe'
              copied = false
            }}
          >
            Iframe embed
          </button>
        </div>

        <button type="button" class="copy-btn" onclick={copySnippet}>
          {copied ? 'Copied' : shareKind === 'link' ? 'Copy link' : 'Copy iframe'}
        </button>
      </div>

      <pre class="code-line"><code>{snippet}</code></pre>
    </div>
  </div>
</div>

<style>
  .showcase {
    display: grid;
    grid-template-columns: 1fr;
    gap: 2rem;
    align-items: start;
  }

  @media (min-width: 60rem) {
    .showcase {
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
      gap: 2.5rem;
    }
  }

  .crop-stage {
    position: relative;
    width: 100%;
    aspect-ratio: 960 / 504;
    overflow: hidden;
    background: #141518;
    clip-path: var(--pixel-corners-lg);
  }

  .crop-stage::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--rule);
    clip-path: var(--pixel-card-ring);
  }

  .crop-bg {
    width: 100%;
    height: 100%;
    object-fit: cover;
    image-rendering: pixelated;
  }

  .dim-mask {
    position: absolute;
    inset: 0;
    background: rgb(20 21 24 / 0.52);
    clip-path: polygon(
      evenodd,
      0 0,
      100% 0,
      100% 100%,
      0 100%,
      0 0,
      20% 18%,
      78% 18%,
      78% 82%,
      20% 82%,
      20% 18%
    );
  }

  .selection-box {
    position: absolute;
    left: 20%;
    top: 18%;
    width: 58%;
    height: 64%;
    border: 2px solid #5fb3a8;
  }

  .size-badge {
    position: absolute;
    left: -2px;
    bottom: calc(100% + 6px);
    padding: 0.125rem 0.5rem;
    background: #141518;
    border: 1px solid #5fb3a8;
    color: #e4e4e7;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1.125rem;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .handle {
    position: absolute;
    width: 10px;
    height: 10px;
    background: #e4e4e7;
    border: 2px solid #141518;
  }

  .tl {
    top: -6px;
    left: -6px;
  }
  .tr {
    top: -6px;
    right: -6px;
  }
  .bl {
    bottom: -6px;
    left: -6px;
  }
  .br {
    bottom: -6px;
    right: -6px;
  }

  .utc-stamp {
    position: absolute;
    left: 0;
    bottom: 0;
    padding: 0.125rem 0.5rem;
    background: rgb(20 21 24 / 0.78);
    color: #ffffff;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1.125rem;
    font-variant-numeric: tabular-nums;
  }

  .controls-col {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .control-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
  }

  .field-label {
    color: var(--muted);
    font-size: 0.9375rem;
    min-width: 6rem;
  }

  .seg-group {
    display: inline-flex;
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--surface);
    border: 1px solid var(--rule);
  }

  .seg-group button {
    min-height: 2rem;
    padding: 0 0.75rem;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    font-size: 0.9375rem;
    cursor: pointer;
  }

  .seg-group button.active {
    background: var(--paper);
    border-color: #5fb3a8;
    color: var(--text);
  }

  .stamp-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text);
    font-size: 0.9375rem;
    cursor: pointer;
  }

  .stamp-toggle input {
    width: 1.125rem;
    height: 1.125rem;
    accent-color: #5fb3a8;
  }

  .share-box {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding-top: 1rem;
    border-top: var(--ui-px) solid var(--rule);
  }

  .share-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .copy-btn {
    min-width: 7.5rem;
    min-height: 2.25rem;
    padding: 0 0.875rem;
    border: 1px solid #5fb3a8;
    background: transparent;
    color: #5fb3a8;
    font-size: 0.9375rem;
    cursor: pointer;
  }

  .copy-btn:hover {
    background: rgb(95 179 168 / 0.12);
  }

  .code-line {
    margin: 0;
    padding: 0.875rem 1rem;
    background: #141518;
    border: 1px solid var(--rule);
    color: #e4e4e7;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.8125rem;
    line-height: 1.35rem;
    white-space: pre-wrap;
    word-break: break-all;
    min-height: 5.5rem;
    display: flex;
    align-items: center;
  }
</style>
