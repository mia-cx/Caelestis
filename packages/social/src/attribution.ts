import { decodePng } from '@caelestis/shared'

// Labels rasterized for the Worker GIF encoder, which has no fonts.
/** From apps/frontend/static/social/osm-attribution.svg. */
const OPEN_STREET_MAP =
  'iVBORw0KGgoAAAANSUhEUgAAALQAAAASCAYAAADyiPTBAAAACXBIWXMAAAsTAAALEwEAmpwYAAAIWUlEQVRoge2Z5W8UaxTG+WP4QHAtWoIWCNAigeIaKC6FECwQIARNseLuXiSBBofiDe4EAsW6Xe/udn23e/Ob5JCXubPQmwsUmQ8nnXn3lSPPec55p1USiUSxKaYPEn+ID6pUtgKmmD5ImIA2QWASQcJkaBMEiT/eB2bL8QsEwZTEjwd0UVGRdfz48YERI0YER44cGRw1alTw4cOHdqO5sVisOCcnx9u4ceNYw4YN423atInu2LGj9EcE6uLFi86uXbtGOIfzFi5c6ON8fissLHQ8e/bM9j3OuXr1quP169faXllZWYGOHTtGotHoF3OGDh2KXwK/CiCLioqsly9fdhr9hv6hUMiyceNGz/bt2yscG2zeu3fvD4nlTwP0u3fvrP379w99+PDBarPZSp4/f25zuVwlgPvOnTv/AvW8efPK+vTpE/r06ZOV97dv31o7d+4cWbt2red7KhsIBCz16tWL37t3T9PB6XSWZGRkRPbs2aM5fNiwYcELFy4YBvS/St++fUM3b9508NyjR49w/fr145cuXXKq4Kldu3a8V69e4coOokhOTo4XSZagJP7SpUt9q1atMpxjJHa7vaRZs2axyrbtfwF60qRJfkC9ZMkS3+zZs8v4O3XqVL/P57PASupcr9drqVGjRjngUsdJgrp168bD4bAFRti8ebNn8ODBIYBfUFCgAQXZuXNnKaAggWT8xo0bjtzcXA9npqenh1esWKEFgPPr1KkTl8RBHj16ZL9796797NmzTkAHEz1+/NjOWs7MzMwMffz40VpYWGjnfMC5YcMGTzwe19a/fPnSlpWVFczIyAhjJ/qePHnShe4k5atXr2ysmTZtmp895dzVq1d7J06cGBBAk/j8ToKptmzZskWzfdCgQZrt165d+2y7Ktu2bSvt1q1bGH2vXLniEGIYO3ZsID09PTJz5swyt9ut+XjWrFllR44ccTN34MCBIex98+aNNTU1NYYcO3bMBZls2rTJg37Xr193kOzYBqCJL/qQtJKkZ86ccaKrSlLEEJuqVatWjq2Mnzt3zsk69t26dWspfiT26MdcqjpJMG7cOE3vCRMmBIqLi0sqFdAwMaVGZR+r1aophYKAWMZhy9TU1KjRPikpKXGcMnfu3LIOHTpEYPkXL17YGMcJeXl5rt69e4cJFMFr3bp1lEQCUAD3wYMHdsALQ9y/f19jZRioVq1a5YCGgMGUjFNOCS5r0Z3zCALgYI/mzZvHnj59avP7/Zbhw4cHYXWeW7ZsGYW9CPaMGTP8gJq9sP38+fNO9gLQJEzTpk1j0naQaKdPn3aJj8aMGROQNougt2rVKirg69SpUwQbaYewHT+ofkJngo9PaHNkTlpaWhRwotvy5cu96C1nE4fS0lILPsjMzAyj16JFi3xIMBi0ZGdn+0kQbHM4HCX4k3EAjc34hGROSUmJ8QyxoKvoxJ63bt1yEJcmTZrEPB6PBf+RMOiIfti+f/9+t8ViKalatWqCpKSCz5kzp2zNmjUaCZHMK1eu9P4SgAY0MgZT8RdH4UgZJ8NxvNE+9LmwB4DGWBmHEU+cOOGiL588ebIfZwpTAwoCrFYCenjAI++A49ChQ25YgOpAYuhbDgBNT80zTu/SpUtEzoFNhgwZEiTYBEjGCTbrjFoOmBU96OFJSnzEegE0TAVA8vLy3NgLwwug2Vt0B5SqLQiJt2/fPre8U4nYS/VrJBIprl69ejl/ATRVjHESGiLQtxzZ2dlahZL1KqAFbAhsfeDAAXcyQKstB+tIGJmTn5+vxQlAQzIyTs+NX0nCZPeunwpoyhwllMDDAJQiQAhzUbbVuTB3zZo1y/WsQ2YDNvpeAnzw4EG3uj+AHDBgQIgzBFAIrAygmSPzR48eHTh16pSL7N+1a1epEbsZAVqSEP0BnnoO++Xn5zvbt28fVcdFTyNAHz9+3EVZXbZsmZdnFdDYAdBgIwINgATQR48e/Ww7F0xAr/e3OgbwqEhilwj+pDpyjgCFdgrGNQL04cOH3UaAVluL6dOn+3fv3q3ZToWScVowPaAXL17sU9kWMgP4ALpFixZf9Nm0gQsWLPAxjm8qFdC0CWQeJZCgUW5xJP2RejESIcgwFszCO+Cmv8Mg3gE0a3mmzFP+ATzAwKHCcLAFIEoG6CdPnti4FAJ6+Q0WINl4hvHpBfWAxrl8eSGgvBNAemDAQMmlJDOOndwZeKbHxHYV0OhOgAAaiaoCGvaEBHim+vAugKYK8Yx/aFtoq1T/8eVhypQp2hwYmBYOW2k93r9/r82ldRImTgbo3NxcD4D9FqBJfMYgKPxCK0RC0bIxLi0KgKYa4yPG8S2+kLYL2+i19YCeP3++T762EIO2bdtGKxXQCK0C5REwAUaYOdknIRwDEBo1aqRdynAAn9PEcABNySf4GEcAJcDsS4D4nRaCNckAzTO9L5c/koLzevbsGSao/LZ+/XpPgwYN4rC0CmgE5iJ4tFH0tAIq9gMQBBPdBCjMp2XiQiWAFl0kOfUMje0kAgmObgCDoKu2q22ACEADZN27dw+jt3yFwGZ6cXRm7e3bt+1fA3RBQYGDVmfdunWerwEasuGsdu3aRaX9ALjoz0UYnyIAmt+oYviMZ+KclpYWYX2/fv1CtH96QLMOnWjraJtoaSod0CpYYaOKbAa7cMHQf6+VHhoAC4urwoUDqajSfH7i5qz/soJ8TVf0ExZVBX1pneTLR0X2MhIqEyyujkkPTYUzsl0VQKVfj60ARu/TZBIOhy0Vmcs5RvYZ+VTvCxJDqloyQQf0lv8R/FH/KdRfCv8m0V8KTUn8/oCmLHK5+BuDyT+nvsVmpiR+L0CbYvog8ZN8YALaBFvxn+SDfwD/pYY2m/hlGAAAAABJRU5ErkJggg=='
/** From credit-museum.svg. */
const MUSEUM =
  'iVBORw0KGgoAAAANSUhEUgAAAFsAAAASCAMAAAADv1IPAAAB7FBMVEX////9/f03NzdVVVVLS0uHh4eWlpbt7e2hoaH7+/vV1dXHx8d+fn4vLy/5+fk8PDxDQ0PMzMz4+PiBgYH8/PyVlZUpKSnf39/v7+9PT09ra2teXl5OTk7q6upISEj29vZXV1dcXFzb29soKCjU1NRnZ2fAwMC2tracnJzz8/M7OztPT082NjbR0dGbm5tubm6mpqb6+vphYWFGRkagoKB6enrFxcWkpKTi4uKOjo4yMjKYmJhXV1e3t7evr69bW1tGRkbs7Ozr6+s1NTXw8PDGxsZlZWU5OTnu7u6ysrJBQUHDw8NCQkK5ubl0dHRpaWm6urqoqKiamprp6elzc3N4eHgwMDBSUlKSkpJwcHBRUVG7u7uGhoaXl5e+vr5QUFD39/fh4eFOTk5iYmJKSkouLi6ioqKPj4+8vLzW1taKiorIyMh5eXnd3d3y8vKFhYVfX186Ojqrq6uUlJRJSUmNjY3Z2dnm5ubNzc19fX1YWFi0tLRqamrg4OB1dXVycnKxsbGMjIzJycmurq719fVMTEyurq44ODidnZ21tbWAgIAnJyczMzO/v79TU1OwsLAuLi5ERERsbGxNTU3n5+e9vb3Pz89aWlp7e3vl5eXCwsJHR0fx8fHj4+OpqamJiYlWVlZkZGQlJSUmJiZHshVfAAAAonRSTlPm5vz5+vPx6PDm6uz0/ef8++vn9Obx/uno+fb4+ej65/j46v7q9u3u8Of8+vzr8fbv5vf78PTs8Ony/fH57e74+ujo/efs9/zo7vvs++319u3v8ej19f358vX57fPx7fnn6fr3+v3w8u3q8+z16ufz+Pzv8fry6ujr9Pju9un19e7y6+/n+u788O70/v3t+e7++/b66O3r+PTp7Prn6e/z+feTyxaSAAAACXBIWXMAAAsTAAALEwEAmpwYAAACCUlEQVQ4y+3U1W8bQRAH4N+Z9i4X+5yzHceMccwcp2FmZmYuMzMzM8M/2vU5Va3KUpWHvrSdh9nV7uiTdjW7wP/4u2LQB0ylOMC6J7eQdBesqxJ4mv1C2S7svXOAItSOC507C4qignWqmv00Wz1kF3a7HKP2qBLDYzCn5U9t1GZG6hZPMKivm4kjcNdqlg6kmj7Cwb2qJkN+QLctVq582cb719bYKVTvA2NBnF2dyShD1Xl2okYzrHOv4VIDZDr9fJLas68czT2nT3Ye6NJGxpRc/3F91i5O9uLKNTVhKwEnvxFjtqYxuMk9MqG8AkwplNoPHz1bb1qX83DLVbMPQlkfgYwgUcrROyEvpoKztWeAANYNLHvfKNlHx3Hj+g+bD+synN4TZdnHth17DkYBmCzJs2sNgoiL8RVAJoLxaBRFb4Xiy5NDxw4BS/p7t1mWtUn2wWDkPNRkYxxY5OHetH92fEvTXVJ+Dg5qG2DUAvJ829tkAbqblNTuh+8ZvZOBeXSFu3tDHA5XmO6AOAOSjQ55PbVvukAm+DQLzfrSuwWMnhUHVFgobDOtUaDta4bazkZthNoPgh2NlhHo7KaY3pty9fmRsxsmNNRusyseyvnllGvtE14+cfVUoSRsMt8qaP8MGWnmpInYIg0OqZdbNL/W5drweSKbbdld7vdNLyN/7ol6uX/+l/oO5vxUwHbcLXwAAAAASUVORK5CYII='
/** From credit-museum-history.svg, for frames older than the museum's own recording. */
const MUSEUM_AND_DAILY_ARCHIVES =
  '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'

/** Draws onto one RGBA frame. */
export type Stamp = (frame: Uint8Array) => void

const decodeLabel = (png: string) => decodePng(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)))
type Label = Awaited<ReturnType<typeof decodeLabel>>

/** Draws `label` with its left edge at `left`, along the bottom of a frame. */
const bottomStamp =
  (label: Label, left: number, width: number, height: number): Stamp =>
  (frame) => {
    for (let y = 0; y < label.height; y++) {
      for (let x = 0; x < label.width; x++) {
        const targetX = left + x
        const targetY = height - label.height + y
        if (targetX < 0 || targetY < 0) continue
        const source = (y * label.width + x) * 4
        const target = (targetY * width + targetX) * 4
        const alpha = label.pixels[source + 3] / 255
        for (let c = 0; c < 3; c++)
          frame[target + c] = Math.round(
            label.pixels[source + c] * alpha + frame[target + c] * (1 - alpha),
          )
      }
    }
  }

/** Returns a stamp that keeps map attribution visible in a frame, above the pixel artwork. */
export const mapAttributionStamp = async (width: number, height: number): Promise<Stamp> => {
  const label = await decodeLabel(OPEN_STREET_MAP)
  return bottomStamp(label, width - label.width, width, height)
}

/**
 * Returns a stamp that credits Wplace Museum, and Hugi-R's Wplace Daily Archives when `daily` says
 * a frame may show one of its snapshots. It sits left of the map's, on frames with room for both.
 */
export const museumCreditStamp = async (
  width: number,
  height: number,
  daily: boolean,
): Promise<Stamp> => {
  const [label, map] = await Promise.all(
    [daily ? MUSEUM_AND_DAILY_ARCHIVES : MUSEUM, OPEN_STREET_MAP].map(decodeLabel),
  )
  return label.width + map.width > width ? () => {} : bottomStamp(label, 0, width, height)
}
