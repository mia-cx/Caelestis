<script lang="ts">
  /** What the panel says in place of an answer: loading, a failure, or nothing there. */
  import * as m from '@caelestis/i18n/messages'
  import Throbber from '../Throbber.svelte'

  type Props = {
    loading?: boolean
    text?: string
    /** What helps from here, if anything does. */
    action?: { name: string; run: () => void }
  }
  let { loading = false, text, action }: Props = $props()
</script>

<div class="status">
  <Throbber active={loading} label={m.common_loading()} scale={2} />
  {#if text}<p role="status">{text}</p>{/if}
  {#if action}<button class="caelestis-bevel" onclick={action.run}>{action.name}</button>{/if}
</div>

<style>
  .status {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px 12px;
  }
  p {
    margin: 0;
    color: var(--muted);
    text-align: center;
  }
  button {
    height: 32px;
    padding: 0 14px;
    color: var(--text);
    font: 500 var(--size) var(--font);
    cursor: pointer;
    --caelestis-bevel-size: 32px;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-caelestis-style='classic']) button {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--raised);
  }
  :global([data-caelestis-style='classic']) button:hover {
    background: var(--hover);
  }
</style>
