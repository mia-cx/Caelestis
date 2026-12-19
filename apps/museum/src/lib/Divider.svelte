<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  let { split, label, onChange, onwheel, whole = false }: {
    split: number
    label: string
    onChange: (value: number) => void
    onwheel?: (event: WheelEvent & { currentTarget: HTMLInputElement }) => void
    /** Allow dragging anywhere on a fixed picture. On a map, leave room for panning. */
    whole?: boolean
  } = $props()

  function drag(event: PointerEvent & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget
    if (event.type === 'pointerdown') {
      if (!event.isPrimary || event.button !== 0) return
      event.preventDefault()
      input.focus({ preventScroll: true })
      input.setPointerCapture(event.pointerId)
    }
    if (!input.hasPointerCapture(event.pointerId)) return
    const { left, width } = input.getBoundingClientRect()
    onChange(Math.max(0, Math.min(100, Math.round(100 * (event.clientX - left) / width))))
  }
</script>

<div class="divider" class:whole style:--split={split + '%'}>
  <input
    type="range"
    aria-label={label}
    aria-valuetext={m.divider_value({ left: split, right: 100 - split })}
    value={split}
    onpointerdown={drag}
    onpointermove={drag}
    {onwheel}
    oninput={(event) => onChange(event.currentTarget.valueAsNumber)}
  />
  <div class="handle" aria-hidden="true">
    <svg width="32" height="24" viewBox="0 0 32 24" fill="currentColor">
      <path d="M2 10h3V7h3V4h3v16H8v-3H5v-3H2zM30 10h-3V7h-3V4h-3v16h3v-3h3v-3h3z" />
    </svg>
  </div>
</div>

<style>
  .divider {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    --grip: 44px;
  }
  input {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    opacity: 0;
    appearance: none;
    cursor: ew-resize;
    touch-action: none;
    pointer-events: auto;
    clip-path: inset(0 max(0px, 100% - var(--split) - 24px) 0 max(0px, var(--split) - 24px));
  }
  .whole input { clip-path: none; touch-action: pan-y; }
  .divider::before, .handle {
    position: absolute;
    left: var(--split);
    background: white;
    box-shadow: 0 0 0 2px #141518;
  }
  .divider::before {
    content: '';
    transform: translateX(-50%);
    height: 100%;
    width: 4px;
  }
  .handle {
    top: 50%;
    left: clamp(24px, var(--split), 100% - 24px);
    transform: translate(-50%, -50%);
    display: grid;
    place-items: center;
    width: var(--grip);
    height: var(--grip);
    color: #141518;
    border-radius: var(--radius);
  }
  input:focus-visible + .handle {
    outline: 4px solid var(--accent);
    outline-offset: 2px;
    box-shadow: 0 0 0 8px white;
  }
</style>
