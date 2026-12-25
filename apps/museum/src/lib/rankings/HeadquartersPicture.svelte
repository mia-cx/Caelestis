<script lang="ts">
  /** The spot of a headquarters as the museum's own map shows it at `t`: Wplace's pictures of
   * them hold only what the alliance painted there, which for most is next to nothing. */
  import type { Player } from '../player.ts'
  import { createFollower } from './follow.ts'

  type Props = { player: Player; at: [x: number, y: number]; t: number }
  let { player, at, t }: Props = $props()

  /** Its side in CSS pixels, at half size: most headquarters claim 250 canvas pixels a side. */
  const SIDE = 128
  const AROUND = SIDE

  let picture = $state<string>()
  $effect(() => {
    const show = (url?: string) => {
      if (picture) URL.revokeObjectURL(picture)
      picture = url
    }
    const follower = createFollower<Blob>((shown) =>
      show(shown.state === 'ready' && shown.answer ? URL.createObjectURL(shown.answer) : undefined),
    )
    $effect(() => {
      const [x, y] = at.map(Math.round)
      const ask = async (moment: number) => {
        const png = await player.exportArea(
          {
            area: { x: [x - AROUND, x + AROUND], y: [y - AROUND, y + AROUND] },
            format: 'png',
            level: 0,
            scale: 1,
            time: { at: moment },
            timestamp: false,
            flash: false,
            loops: false,
            tight: false,
          },
          undefined,
          undefined,
          0,
          () => {},
        )
        return new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' })
      }
      follower.want({ subject: `${x},${y}`, t, ask })
    })
    return () => {
      follower.stop()
      show()
    }
  })
</script>

<div style:width={`${SIDE}px`} style:height={`${SIDE}px`}>
  {#if picture}<img src={picture} alt="" width={SIDE} height={SIDE} draggable="false" />{/if}
</div>

<style>
  img {
    display: block;
  }
</style>
