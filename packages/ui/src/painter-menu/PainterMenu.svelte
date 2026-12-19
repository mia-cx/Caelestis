<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import ContextMenu from '../foundations/ContextMenu.svelte'
  import type { ContextMenuItem, ContextMenuModel } from '../foundations/context-menu.js'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import type { PainterMenuIntent, PainterMenuModel } from './model.js'

  /** The painters under an administrator's right-click, each opening a submenu of what to do. */
  let { model, onIntent }: { model: PainterMenuModel | undefined; onIntent: (intent: PainterMenuIntent) => void } =
    $props()

  interface Item extends ContextMenuItem {
    readonly intent?: PainterMenuIntent
  }

  const BAN_LABELS = { event: m.painter_ban_event(), server: m.painter_ban_server() } as const

  const menu = $derived<ContextMenuModel<Item> | undefined>(
    model && {
      id: model.id,
      x: model.x,
      y: model.y,
      items: model.painters.map(({ key, name, userId, colour, banScopes }) => ({
        id: key,
        label: `${name} #${userId}`,
        colour,
        children: [
          { id: 'fly', label: m.painter_fly_to(), icon: 'flyTo', intent: { type: 'fly', key } },
          ...banScopes.map((scope): Item => ({
            id: `ban-${scope}`,
            label: BAN_LABELS[scope],
            icon: 'ban',
            group: 'moderate',
            danger: true,
            intent: { type: 'ban', key, scope },
          })),
        ],
      })),
    },
  )
</script>

<MenuStyles />
<ContextMenu
  {menu}
  onChoose={(_, item) => { if (item.intent !== undefined) onIntent(item.intent) }}
  onDismiss={() => onIntent({ type: 'dismiss' })}
/>
