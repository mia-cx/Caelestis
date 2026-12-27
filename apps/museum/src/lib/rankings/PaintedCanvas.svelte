<script lang="ts">
  /** The painted part of a headquarters' canvas at `scale` CSS pixels to one of its own. While the
   * next one loads it stays as large, and blank. */
  import type { Attachment } from 'svelte/attachments'
  import type { Painted } from './canvas.ts'

  let { picture, scale }: { picture: Painted; scale: number } = $props()

  const draw = ({ width, height, bitmap }: Painted): Attachment<HTMLCanvasElement> => (canvas) => {
    canvas.width = width
    canvas.height = height
    if (bitmap) canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  }
</script>

<canvas
  {@attach draw(picture)}
  class:sharp={scale >= 1}
  style:width={`${picture.width * scale}px`}
  style:height={`${picture.height * scale}px`}
></canvas>

<style>
  /* A grey that both black and white ink show on, in either theme. */
  canvas {
    display: block;
    background: #c9ccd3;
  }
  .sharp {
    image-rendering: pixelated;
  }
</style>
