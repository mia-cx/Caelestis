<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { flushSync } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import type { IconName } from '../foundations/icons.svelte.js'
  import Modal from '../foundations/Modal.svelte'
  import { prefersReducedMotion, surfaceCloseDurationMs } from '../foundations/motion.js'
  import type { ConfirmDialogModel, NotificationsIntent, NotificationsModel, OneTimeSecretDialogModel, ToastKind, ToastModel } from './model.js'

  const KIND_ICON: Record<ToastKind, IconName> = { info: 'info', warning: 'warning', error: 'error' }

  let { model, onIntent }: { model: NotificationsModel; onIntent?: (intent: NotificationsIntent) => void } = $props()
  // The confirm button takes focus, so Enter confirms and Escape cancels.
  let confirmButton = $state<HTMLButtonElement>()
  let copySecret = $state<HTMLButtonElement>()
  let secretField = $state<HTMLInputElement>()
  let inviteField = $state<HTMLInputElement>()
  let resolvedId = $state<string | null>(null)
  let resolvedSecretId = $state<string | null>(null)
  // Live models resolve immediately; these copies only retain the closing visual shells.
  let confirm = $state<ConfirmDialogModel | null>(null)
  let secret = $state<OneTimeSecretDialogModel | null>(null)
  let expanded = $state(false)
  const liveConfirm = $derived(model.confirm)
  const liveSecret = $derived(model.oneTimeSecret ?? null)
  const confirmOpen = $derived(liveConfirm !== null && liveConfirm.id !== resolvedId)
  const secretOpen = $derived(liveSecret !== null && liveSecret.id !== resolvedSecretId)

  $effect(() => { if (liveConfirm !== null) confirm = liveConfirm })
  $effect(() => { if (liveSecret !== null) secret = liveSecret })

  // Errors are announced at once and stay until dismissed; everything else waits its turn.
  const errors = $derived(model.toasts.filter((toast) => toast.kind === 'error'))
  const notices = $derived(model.toasts.filter((toast) => toast.kind !== 'error'))
  // Newest first: the host appends, and the newest toast is the one on top of the pile.
  const stack = $derived([...model.toasts].reverse())
  const top = $derived(stack[0])
  const listed = $derived(expanded && stack.length > 1)

  $effect(() => {
    if (stack.length <= 1) expanded = false
  })

  // Both resolve paths close the dialog before telling the host, so the page leaves modality at once.
  const answer = (value: boolean): void => {
    const current = model.confirm
    if (current === null || resolvedId === current.id) return
    flushSync(() => { resolvedId = current.id })
    onIntent?.({ type: 'resolve-confirm', id: current.id, value })
  }

  const resolveSecret = (): void => {
    const current = model.oneTimeSecret
    if (current == null || resolvedSecretId === current.id) return
    flushSync(() => { resolvedSecretId = current.id })
    onIntent?.({ type: 'resolve-one-time-secret', id: current.id })
  }

  const copyKind = (status: OneTimeSecretDialogModel['copyStatus']): 'primary' | 'success' | 'warning' =>
    status === 'copied' ? 'success' : status === 'unavailable' ? 'warning' : 'primary'

  /**
   * Keeps a dismissed toast mounted for its declared close duration while `data-state="closing"`
   * runs the CSS exit. A bare `out:` duration is the retention; the visuals are the stylesheet's.
   */
  const toastOut = (node: HTMLElement): { duration: number } => {
    node.dataset.state = 'closing'
    return { duration: prefersReducedMotion() ? 0 : surfaceCloseDurationMs(node) }
  }
</script>

{#snippet toastItem(toast: ToastModel, behind: number)}
  {@const dismissLabel = toast.kind === 'error' ? m.notifications_dismiss_error() : m.notifications_dismiss()}
  <div class="toast caelestis-surface {toast.kind}" out:toastOut>
    <Icon name={KIND_ICON[toast.kind]} class="kind" />
    <span class="message">{toast.message}</span>
    <span class="controls">
      {#if toast.action !== undefined}
        <a class="toast-action" href={toast.action.href} target="_blank" rel="noopener noreferrer">
          {toast.action.label}
        </a>
      {/if}
      {#if behind > 0}
        <Button label={m.notifications_more({ count: behind })} kind="ghost" size="small" onclick={() => (expanded = true)} />
      {/if}
      <Button label={dismissLabel} kind="ghost" size="small" iconOnly onclick={() => onIntent?.({ type: 'dismiss-toast', id: toast.id })}>
        <Icon name="close" />
      </Button>
    </span>
  </div>
{/snippet}

<!-- Announcements live here, out of sight and mounted before anything is inserted; the pile below is the interactive copy. -->
<div class="sr-only" role="alert" aria-atomic="false">
  {#each errors as toast (toast.id)}<p>{toast.message}</p>{/each}
</div>
<div class="sr-only" role="status" aria-live="polite" aria-atomic="false">
  {#each notices as toast (toast.id)}<p>{toast.message}</p>{/each}
</div>

<div class="toasts" class:listed>
  {#if listed}
    <div class="list-header">
      <span>{m.notifications_count({ count: stack.length })}</span>
      <Button label={m.notifications_show_less()} kind="ghost" size="small" onclick={() => (expanded = false)} />
    </div>
    {#each stack as toast (toast.id)}{@render toastItem(toast, 0)}{/each}
  {:else if top !== undefined}
    <div class="pile">
      {#each stack.slice(1, 3) as peek, index (peek.id)}
        <div class="peek caelestis-surface" style:--depth={index + 1} aria-hidden="true"></div>
      {/each}
      {@render toastItem(top, stack.length - 1)}
    </div>
  {/if}
</div>

{#if secret !== null}
  {@const tokenCopyLabel = secret.copyStatus === 'copied' ? m.secret_token_copied() : secret.copyStatus === 'unavailable' ? m.secret_token_select() : m.secret_token_copy()}
  {@const inviteCopyLabel = secret.inviteCopyStatus === 'copied' ? m.secret_link_copied() : secret.inviteCopyStatus === 'unavailable' ? m.secret_link_select() : m.secret_link_copy()}
  <Modal open={secretOpen} labelledby="secret-title" initialFocus={copySecret} onClosed={() => (secret = null)}>
    <div class="dialog-box token-box">
      <header><h2 id="secret-title">{m.secret_title()}</h2></header>
      <div class="dialog-body">
        <p class="lead">{m.secret_for({ label: secret.label })}</p>
        <p class="note">{m.secret_note()}</p>
        <div class="secret-value">
          <label for="access-token-value">{m.secret_token()}</label>
          <div class="secret-row">
            <input id="access-token-value" bind:this={secretField} class="secret caelestis-field" aria-label={m.secret_token()} readonly value={secret.value} onfocus={(event) => event.currentTarget.select()} />
            <span class="copy" aria-live="polite"><Button bind:element={copySecret} label={tokenCopyLabel} kind={copyKind(secret.copyStatus)} onclick={() => {
              if (model.oneTimeSecret?.copyStatus === 'unavailable') { secretField?.focus(); secretField?.select() }
              else onIntent?.({ type: 'copy-one-time-secret', id: model.oneTimeSecret?.id ?? '' })
            }} /></span>
          </div>
        </div>
        {#if secret.inviteUrl !== undefined}
          <div class="secret-value">
            <label for="invite-link-value">{m.secret_invite_link()}</label>
            <div class="secret-row">
              <input id="invite-link-value" bind:this={inviteField} class="secret caelestis-field" aria-label={m.secret_invite_link()} readonly value={secret.inviteUrl} onfocus={(event) => event.currentTarget.select()} />
              <span class="copy" aria-live="polite"><Button label={inviteCopyLabel} kind={copyKind(secret.inviteCopyStatus)} onclick={() => {
                if (model.oneTimeSecret?.inviteCopyStatus === 'unavailable') { inviteField?.focus(); inviteField?.select() }
                else onIntent?.({ type: 'copy-one-time-invite', id: model.oneTimeSecret?.id ?? '' })
              }} /></span>
            </div>
          </div>
        {/if}
        <div class="dialog-actions">
          <Button label={m.common_done()} onclick={resolveSecret} />
        </div>
      </div>
    </div>
  </Modal>
{/if}

{#if confirm !== null}
  <Modal open={confirmOpen} labelledby="confirm-title" initialFocus={confirmButton} onClose={() => answer(false)} onClosed={() => (confirm = null)}>
    <div class="dialog-box">
      <header><h2 id="confirm-title">{confirm.title}</h2></header>
      <div class="dialog-body">
        <p class="lead">{confirm.body}</p>
        <p class="note">{confirm.note}</p>
        <div class="dialog-actions">
          <Button label={m.common_cancel()} onclick={() => answer(false)} />
          <Button bind:element={confirmButton} label={confirm.confirmLabel} kind="danger" onclick={() => answer(true)} />
        </div>
      </div>
    </div>
  </Modal>
{/if}

<style>
  .sr-only {
    position: absolute;
    inset: 0 auto auto 0;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .sr-only p { margin: 0; }

  /*
   * The host places the column: beside the docked panel when there is room, otherwise along the
   * bottom edge. The fallbacks below clear wplace's rail on their own.
   */
  .toasts {
    position: fixed;
    inset-inline-end: var(--caelestis-toasts-inset-end, 3.75rem);
    inset-block-end: 0.5rem;
    /* The host can lift toasts above its own raised surfaces, so their actions stay reachable. */
    z-index: var(--caelestis-toasts-layer, 40);
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    inline-size: var(--caelestis-toasts-inline-size, min(24rem, calc(100vw - 4.25rem)));
    max-block-size: calc(100dvh - 1rem);
    color: var(--caelestis-text);
    font: 500 0.8125rem/1.35 var(--caelestis-font);
    pointer-events: none;
  }
  /* In a short window the capture card rises over Wplace's scoreboard (1001); toasts stay above it,
     and above any higher layer the host gave them, so their actions remain reachable. */
  @media (max-width: 1080px) and (max-height: 560px) {
    .toasts { z-index: max(1002, var(--caelestis-toasts-layer, 40)); }
  }

  .toasts.listed { overflow-y: auto; overscroll-behavior: contain; pointer-events: auto; }
  .toasts > * { flex-shrink: 0; pointer-events: auto; }

  .list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0.25rem 0.25rem 0.75rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-surface);
    box-shadow: var(--caelestis-popover-shadow);
    color: var(--caelestis-muted-text);
  }

  /* The pile leaves room above the top card for the cards peeking out behind it. */
  .pile { position: relative; margin-block-start: 1rem; }

  .peek {
    position: absolute;
    inset: 0;
    z-index: calc(0 - var(--depth));
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-surface);
    box-shadow: var(--caelestis-popover-shadow);
    translate: 0 calc(var(--depth) * -0.5rem);
    scale: calc(1 - var(--depth) * 0.04);
    opacity: calc(1 - var(--depth) * 0.2);
  }

  /* The kind colours the icon, border, and tint; the message keeps the surface's text colour so it reads in every theme. */
  .toast {
    --toast-open-dur: var(--caelestis-duration-fast);
    --toast-close-dur: var(--caelestis-duration-quick);
    --toast-ease: var(--caelestis-ease-smooth-out);
    --caelestis-surface-close-duration: var(--toast-close-dur);
    position: relative;
    z-index: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    min-block-size: 2.5rem;
    padding: 0.25rem 0.25rem 0.25rem 0.75rem;
    /* Mixed in oklab: wplace's white is oklch(100% 0 0), whose hue 0 would otherwise turn every tint pink. */
    border: 1px solid color-mix(in oklab, var(--kind) 40%, var(--caelestis-border));
    border-radius: var(--caelestis-radius);
    background: color-mix(in oklab, var(--kind) 8%, var(--caelestis-surface));
    box-shadow: var(--caelestis-popover-shadow);
  }

  .toast.info { --kind: var(--caelestis-primary); }
  .toast.warning { --kind: var(--caelestis-warning); }
  .toast.error { --kind: var(--caelestis-danger); }

  .toast :global(.kind) { flex: 0 0 auto; inline-size: 1.125rem; block-size: 1.125rem; color: var(--kind); }
  /* The message keeps a readable measure; when the controls do not fit beside it they drop to a second line, right-aligned. */
  .message { flex: 1 1 10rem; min-inline-size: 0; padding-block: 0.25rem; overflow-wrap: anywhere; }
  .controls { display: flex; flex: 0 0 auto; align-items: center; gap: 0.25rem; margin-inline-start: auto; }

  .toast-action {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    min-block-size: 2rem;
    padding-inline: 0.625rem;
    border: 1px solid var(--caelestis-border);
    border-radius: var(--caelestis-radius);
    background: var(--caelestis-raised-surface);
    color: inherit;
    font-weight: 600;
    text-decoration: none;
    white-space: nowrap;
  }

  @media (hover: hover) {
    .toast-action:hover { background: color-mix(in oklab, currentColor 10%, var(--caelestis-raised-surface)); }
  }

  .toast {
    transition:
      opacity   var(--toast-open-dur) var(--toast-ease),
      translate var(--toast-open-dur) var(--toast-ease),
      scale     var(--toast-open-dur) var(--toast-ease);
    @starting-style { opacity: 0; translate: 0 var(--caelestis-distance-base); }
  }
  .toast:global([data-state='closing']) {
    opacity: 0;
    pointer-events: none;
    translate: 0 var(--caelestis-distance-small);
    scale: var(--caelestis-scale-tiny);
    transition-duration: var(--toast-close-dur);
  }
  @media (prefers-reduced-motion: reduce) {
    .toast { transition: opacity var(--toast-close-dur) ease-out; }
  }

  @media (prefers-reduced-motion: no-preference) {
    .peek { transition: translate var(--caelestis-duration-fast), scale var(--caelestis-duration-fast), opacity var(--caelestis-duration-fast); }
  }

  .dialog-box {
    display: flex;
    flex-direction: column;
    max-block-size: min(85vh, 42rem);
    overflow: hidden;
    font: 500 0.95rem/1.45 var(--caelestis-font);
  }

  header {
    padding: 1rem 1.25rem;
    border-block-end: 1px solid var(--caelestis-border);
    background: color-mix(in oklab, var(--caelestis-surface) 88%, transparent);
  }

  h2 { margin: 0; font-size: 1.25rem; line-height: 1.2; }
  header { flex-shrink: 0; }
  .dialog-body { flex: 1 1 auto; min-block-size: 0; padding: 1rem 1.25rem 1.25rem; overflow: auto; }
  p { margin: 0; }
  .lead { font-size: 1.05rem; }
  .note { margin-block-start: 0.25rem; color: var(--caelestis-muted-text); white-space: pre-line; }
  .dialog-actions { display: flex; justify-content: flex-end; gap: 0.75rem; margin-block-start: 1.5rem; }
  /* Dialog answers are bold at the dialog's text size, the deciding one at least 8rem wide; copy buttons stay 44px tall. */
  .dialog-actions :global(button), .copy :global(button) { --button-size: var(--caelestis-touch-target); --button-font-size: 1em; font-weight: 700; }
  .copy :global(button) { --button-size: 2.75rem; }
  .dialog-actions :global(button.danger) { min-inline-size: 8rem; }
  .secret-value { display: grid; gap: 0.375rem; margin-block-start: 1rem; }
  .secret-row { display: flex; gap: 0.5rem; }
  .copy { display: flex; flex: 0 0 9.5rem; }
  .copy :global(button) { flex: 1; white-space: nowrap; }
  .secret { inline-size: 100%; min-inline-size: 0; min-block-size: 2.5rem; padding-inline: 0.65rem; border: 1px solid var(--caelestis-border); border-radius: var(--caelestis-radius); background: var(--caelestis-raised-surface); color: inherit; font: 500 0.85rem var(--caelestis-mono-font); }
  .toast-action:focus-visible { outline: 2px solid var(--caelestis-focus); outline-offset: 2px; }

  @media (max-width: 26rem) {
    .secret-row { flex-direction: column; }
    .copy { flex-basis: auto; }
    .copy :global(button) { white-space: normal; }
  }

  @media (forced-colors: active) {
    .toast, .toast-action, .peek { border-color: CanvasText; }
    .toast :global(.kind) { color: CanvasText; }
  }
</style>
