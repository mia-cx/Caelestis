<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import Toggle from '../foundations/Toggle.svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import SettingRow from '../foundations/SettingRow.svelte'
  import TemplateTree from '../tree/TemplateTree.svelte'
  import type { ClaimRowModel, PanelDrawersModel, PanelIntent } from './model.js'
  let { model, onIntent }: { model: PanelDrawersModel; onIntent: (intent: PanelIntent) => void } = $props()
  const count = $derived(model.tree.entries.length)
  const presence = $derived(model.presence)
  const claims = $derived(presence?.claims ?? [])
  const myClaims = $derived(claims.filter((claim) => claim.mine))
  const otherClaims = $derived(claims.filter((claim) => !claim.mine))
  const favouritesId = $props.id()
  const paintersId = `${favouritesId}-painters`
  const bannedId = `${favouritesId}-banned`
  const claimsId = `${favouritesId}-claims`
  let open = $state(false)
  let paintersOpen = $state(false)
</script>

<section class="drawer t-acc" data-open={String(open)} aria-label={m.favourites_drawer()}>
  <div class="t-acc-panel" id={favouritesId} inert={!open} aria-hidden={!open}>
    <div class="t-acc-panel-inner">
      <div class="list">
        {#if model.canShowOthers}
          <div class="options">
            <SettingRow label={m.favourites_show_everyone()} compact>
              <Toggle
                label={m.favourites_show_everyone()}
                compact
                checked={model.showOthers}
                onChange={(show) => onIntent({ type: 'favourites-visibility', showOthers: show })}
              />
            </SettingRow>
          </div>
        {/if}
        {#if model.error}
          <div class="notice" role="status">
            <span>{model.error}</span>
            <Button label={m.common_retry()} size="compact" onclick={() => onIntent({ type: 'favourites-retry' })} />
          </div>
        {/if}
        {#if count === 0}
          <p class="empty">{m.favourites_empty()}</p>
        {:else}
          <TemplateTree model={{ ...model.tree, displayMode: undefined }} toolbar={false} onIntent={(intent) => onIntent({ type: 'favourites-tree', intent })} />
        {/if}
      </div>
    </div>
  </div>
  <button
    class="t-acc-head"
    aria-expanded={open}
    aria-controls={favouritesId}
    onclick={() => {
      open = !open
    }}
  >
    <span>{m.favourites_title()} <span class="count">{count}</span></span>
    <span class="t-acc-chevron" aria-hidden="true"><Icon name="expandLess" /></span>
  </button>
</section>

{#if presence !== undefined}
  <section class="drawer t-acc" data-open={String(paintersOpen)} aria-label={m.presence_drawer()}>
    <div class="t-acc-panel" id={paintersId} inert={!paintersOpen} aria-hidden={!paintersOpen}>
      <div class="t-acc-panel-inner">
        <div class="list presence">
          {#if presence.claims !== undefined}
            <div class="claim-actions">
              <Button
                label={m.presence_claim_region()}
                title={m.presence_claim_region_hint({ shortcut: presence.claimShortcut })}
                size="compact"
                kind="ghost"
                disabled={!presence.canClaim || presence.pending === true}
                onclick={() => onIntent({ type: 'region-claim' })}
              />
            </div>
          {/if}
          {#if presence.message}
            <p class="notice" role="alert">{presence.message}</p>
          {/if}
          {#if presence.players.length === 0}
            <p class="empty">{m.presence_empty()}</p>
          {:else}
            <ul class="players" aria-label={m.presence_nearby()}>
              {#each presence.players as player (player.key)}
                <li class="player">
                  <span class="swatch" style:background={player.colour} aria-hidden="true"></span>
                  <span class="player-text">
                    <span class="player-name">
                      <strong>{player.name}</strong>
                      <small>#{player.userId}</small>
                      {#if player.team}
                        <small class="team"><span class="team-swatch" style:background={player.team.colour} aria-hidden="true"></span>{player.team.name}</small>
                      {/if}
                    </span>
                    <span class="player-activity">{player.activity}</span>
                  </span>
                  <span class="player-actions">
                    {#if player.canFly}
                      <Button label={m.presence_fly_to({ name: player.name })} size="compact" kind="ghost" iconOnly onclick={() => onIntent({ type: 'presence-fly', key: player.key })}>
                        <Icon name="flyTo" size="1rem" />
                      </Button>
                    {/if}
                    {#each player.banScopes ?? [] as scope (scope)}
                      <Button label={m.presence_ban_name({ name: player.name, scope })} size="compact" kind="danger-ghost" onclick={() => onIntent({ type: 'presence-ban', key: player.key, scope })}>{m.presence_ban()}<span class="hidden">{` ${player.name}`}</span> {m.presence_from_scope({ scope })}</Button>
                    {/each}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
          {#if presence.banned !== undefined && presence.banned.length > 0}
            <p class="group-label" id={bannedId}>{m.presence_banned()} <span class="count">{presence.banned.length}</span></p>
            <ul class="players" aria-labelledby={bannedId}>
              {#each presence.banned as banned (banned.key)}
                <li class="player">
                  <span class="player-text">
                    <span class="player-name">
                      <strong>{banned.name}</strong>
                      <small>#{banned.userId}</small>
                    </span>
                    <span class="player-activity">{m.presence_from_scope({ scope: banned.scope })}{#if banned.server}{` · ${banned.server}`}{/if}</span>
                  </span>
                  <span class="player-actions">
                    <Button label={m.presence_unban_name({ name: banned.name, scope: banned.scope })} size="compact" kind="ghost" onclick={() => onIntent({ type: 'presence-unban', key: banned.key })}>{m.presence_unban()}<span class="hidden">{` ${m.presence_name_from_scope({ name: banned.name, scope: banned.scope })}`}</span></Button>
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
          {#if presence.claims !== undefined}
            {#if claims.length === 0}
              <p class="group-label" id={claimsId}>{m.claim_bar_claims()}</p>
              <p class="empty">{m.presence_claims_empty()}</p>
            {:else}
              {#snippet claimList(rows: readonly ClaimRowModel[], label: string, id: string)}
                <p class="group-label" {id}>{label} <span class="count">{rows.length}</span></p>
                <ul class="players" aria-labelledby={id}>
                  {#each rows as claim (claim.key)}
                    <li class="player">
                      <span class="swatch" style:background={claim.colour} aria-hidden="true"></span>
                      <span class="player-text">
                        <span class="player-name">
                          <strong>{claim.name}</strong>
                          {#if !claim.mine}<small>#{claim.userId}</small>{/if}
                        </span>
                        <span class="player-activity">{claim.description}</span>
                      </span>
                      <span class="player-actions">
                        {#if claim.canClear}
                          <Button label={m.presence_clear_claim()} size="compact" kind="ghost" iconOnly disabled={claim.clearing ?? false} onclick={() => onIntent({ type: 'claim-clear', key: claim.key })}>
                            <Icon name="trash" size="1rem" />
                          </Button>
                        {/if}
                        <Button label={claim.mine ? m.presence_fly_to_your_claim() : m.presence_fly_to_claim({ name: claim.name })} size="compact" kind="ghost" iconOnly onclick={() => onIntent({ type: 'claim-fly', key: claim.key })}>
                          <Icon name="flyTo" size="1rem" />
                        </Button>
                      </span>
                    </li>
                  {/each}
                </ul>
              {/snippet}
              {#if myClaims.length > 0}
                {@render claimList(myClaims, m.presence_your_claims(), claimsId)}
              {/if}
              {#if otherClaims.length > 0}
                {@render claimList(otherClaims, m.presence_other_claims(), `${claimsId}-others`)}
              {/if}
            {/if}
          {/if}
        </div>
      </div>
    </div>
    <button
      class="t-acc-head"
      aria-expanded={paintersOpen}
      aria-controls={paintersId}
      onclick={() => {
        paintersOpen = !paintersOpen
      }}
    >
      <span>
        {m.presence_title()}
        <span class="count">
          {#if presence.connected}{m.presence_online({ count: presence.online })}{:else}{m.presence_offline()}{/if}
        </span>
      </span>
      <span class="t-acc-chevron" aria-hidden="true"><Icon name="expandLess" /></span>
    </button>
  </section>
{/if}

<style>
  /* Read by screen readers, so each Ban and Unban names its painter; never seen. */
  .hidden { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .drawer {
    --acc-expand: var(--caelestis-duration-fast);
    --acc-collapse: var(--caelestis-duration-fast);
    --acc-chevron: var(--caelestis-duration-fast);
    --acc-ease: var(--caelestis-ease-smooth-out);
    --acc-blur: var(--caelestis-blur-small);
    border-block-start: 1px solid var(--caelestis-border);
    flex: 0 0 auto;
    font:
      400 13px/1.4 var(--caelestis-font);
  }
  .t-acc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-block-size: 44px;
    border-radius: var(--caelestis-radius);
    padding: 10px 12px;
    font-weight: 600;
    background: var(--caelestis-raised-surface);
  }
  .count {
    color: var(--caelestis-muted-text);
    font-weight: 400;
    margin-inline-start: 6px;
  }
  .list {
    max-block-size: min(220px, 40dvh);
    overflow-y: auto;
    padding: 0 0 6px;
  }
  .options {
    padding: 0.25rem 0.75rem 0;
  }
  .presence {
    padding: 0.5rem 0.75rem 0.5rem;
  }
  .claim-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin-block-end: 0.35rem;
  }
  .players {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .group-label {
    margin: 0.5rem 0 0.125rem;
    font-size: 0.6875rem;
    font-weight: 600;
    line-height: 1.5;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--caelestis-muted-text);
  }
  .group-label .count {
    margin-inline-start: 0.25rem;
    letter-spacing: 0;
    text-transform: none;
    font-variant-numeric: tabular-nums;
  }
  .player {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 1.75rem;
    font-size: 0.75rem;
  }
  .swatch {
    flex: 0 0 auto;
    inline-size: 0.625rem;
    block-size: 0.625rem;
    border-radius: 50%;
    outline: 1px solid color-mix(in oklab, currentColor 25%, transparent);
  }
  .player-text {
    display: flex;
    flex: 1 1 auto;
    min-inline-size: 0;
    align-items: baseline;
    gap: 0.375rem;
    overflow: hidden;
    white-space: nowrap;
  }
  .player-name {
    display: flex;
    min-inline-size: 0;
    align-items: baseline;
    gap: 0.25rem;
  }
  .player-name strong {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .player-name small {
    flex: 0 0 auto;
    font-size: 0.6875rem;
    font-variant-numeric: tabular-nums;
    color: var(--caelestis-muted-text);
  }
  .team {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }
  .team-swatch {
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 2px;
  }
  .player-activity {
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--caelestis-muted-text);
  }
  .player-actions {
    display: flex;
    gap: 0.15rem;
    flex: 0 0 auto;
  }
  button {
    width: 100%;
    text-align: start;
    border: 0;
    border-radius: var(--caelestis-radius);
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    padding: 7px 6px;
  }
  button:hover {
    background: color-mix(in oklab, currentColor 10%, transparent);
  }
  button:focus-visible {
    outline: 2px solid var(--caelestis-focus);
    outline-offset: -2px;
  }
  .empty {
    margin: 0.375rem 1rem 0.5rem;
    font-size: 12px;
    line-height: 1.5;
    color: var(--caelestis-muted-text);
  }
  .presence .empty {
    margin-inline: 0;
  }
  .notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin: 0.25rem 0.5rem;
    padding: 0.375rem 0.375rem 0.375rem 0.625rem;
    border-radius: var(--caelestis-radius);
    background: color-mix(in oklab, var(--caelestis-danger) 10%, transparent);
    color: var(--caelestis-text);
    font-size: 12px;
    line-height: 1.35;
  }
  .notice > span {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .t-acc-panel {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--acc-collapse) var(--acc-ease);
  }
  .t-acc[data-open='true'] .t-acc-panel {
    grid-template-rows: 1fr;
    transition: grid-template-rows var(--acc-expand) var(--acc-ease);
  }
  .t-acc-panel-inner {
    overflow: hidden;
    opacity: 0;
    filter: blur(var(--acc-blur));
    transition:
      opacity var(--acc-collapse) var(--acc-ease),
      filter var(--acc-collapse) var(--acc-ease);
  }
  .t-acc[data-open='true'] .t-acc-panel-inner {
    opacity: 1;
    filter: blur(0);
    transition:
      opacity var(--acc-expand) var(--acc-ease),
      filter var(--acc-expand) var(--acc-ease);
  }
  .t-acc-chevron {
    display: inline-flex;
    transform: scaleY(1);
    transform-origin: center;
    transition: transform var(--acc-chevron) var(--acc-ease);
  }
  .t-acc[data-open='true'] .t-acc-chevron {
    transform: scaleY(-1);
  }
  @media (prefers-reduced-motion: reduce) {
    .t-acc-panel,
    .t-acc-panel-inner,
    .t-acc-chevron {
      transition: none !important;
    }
  }
</style>
