import type { Rect } from './export.ts'

/** An event that took place in some areas of the map: Wplace's own, or one its community held. */
export type WplaceEvent = {
  id: 'territory-2026' | 'christmas-2026' | 'record-2026'
  /** Its areas in canvas pixels, for Wplace's own events from its client. */
  areas: readonly Rect[]
  /** When it ran, in Unix milliseconds: from `start` until just before `end`. */
  start: number
  end: number
}

const square = (x: number, y: number, side: number): Rect => ({
  x: [x, x + side],
  y: [y, y + side],
})

export const EVENTS: readonly WplaceEvent[] = [
  {
    id: 'territory-2026',
    areas: [square(635_000, 1_027_000, 2_000)],
    start: Date.parse('2026-11-27T16:00Z'),
    end: Date.parse('2026-11-30T16:00Z'),
  },
  {
    id: 'christmas-2026',
    // 159 albums of 72 pixels a side, the middle one's corner at (466000, 35000).
    areas: [square(466_000 - 79 * 72, 35_000 - 79 * 72, 159 * 72)],
    start: Date.parse('2026-12-24T15:00Z'),
    end: Date.parse('2026-12-31T15:00Z'),
  },
  {
    // The community's own, not Wplace's: the most pixels painted in one day. These are the
    // projects it paints, each around the whole of its art.
    id: 'record-2026',
    areas: [
      // Monster comic panels, Gulf of Maine.
      { x: [636_696, 638_469], y: [742_787, 744_574] },
      // Square board with a pinwheel, Antarctica.
      { x: [825_394, 826_795], y: [1_949_036, 1_950_438] },
      // Giant Goomba, South China Sea.
      { x: [1_689_000, 1_693_010], y: [899_000, 903_010] },
      // Giant Club Penguin penguin, off Antarctica.
      { x: [1_318_083, 1_319_647], y: [1_527_537, 1_529_060] },
      // Comic page, Antarctica.
      { x: [1_540_844, 1_547_796], y: [1_630_312, 1_635_520] },
      // Straw-hat face in four quarters, Bolivia.
      { x: [670_685, 678_755], y: [1_113_668, 1_119_922] },
      // Webtoon strip in three parts, North Atlantic.
      { x: [664_576, 665_656], y: [767_048, 773_720] },
      // Night city skyline, South Atlantic.
      { x: [900_594, 902_294], y: [1_234_233, 1_235_008] },
      // White grid cells L-11 and M-11, north of Sicily.
      { x: [1_098_815, 1_099_814], y: [782_209, 784_207] },
      // Five cartoon figures, Yorkshire Dales.
      { x: [1_012_972, 1_014_139], y: [653_903, 655_100] },
      // Fox-eared character, Philippine Sea.
      { x: [1_811_667, 1_811_981], y: [876_108, 876_492] },
      // Dark forest painting, north-east India.
      { x: [1_550_223, 1_551_052], y: [881_886, 882_972] },
      // Pixel traveller, Antarctica.
      { x: [319_411, 320_515], y: [1_779_600, 1_781_184] },
      // Black room map in pieces, Antarctica.
      { x: [336_561, 339_761], y: [1_780_124, 1_781_228] },
      // Dark strip beside the town map, northern Canada.
      { x: [310_563, 311_336], y: [569_631, 569_701] },
      // Universidad Católica banner, off Chile.
      { x: [611_395, 612_813], y: [1_232_692, 1_233_028] },
      // Red creature on blue pattern, off Vietnam.
      { x: [1_646_662, 1_647_920], y: [951_332, 952_484] },
      // Large cast of game characters, North Pacific.
      { x: [1_893_599, 1_896_501], y: [788_013, 791_731] },
      // Interstellar album cover, North Atlantic.
      { x: [771_802, 772_104], y: [779_629, 779_931] },
      // Stick-figure merpeople, Arctic Canada.
      { x: [375_557, 376_832], y: [334_396, 335_352] },
      // Purple armoured fighter, northern Urals.
      { x: [1_358_774, 1_359_974], y: [506_922, 508_469] },
      // Christ the Redeemer statue, off Rio de Janeiro.
      { x: [777_802, 778_002], y: [1_164_581, 1_164_781] },
    ],
    start: Date.parse('2026-12-26T00:00Z'),
    end: Date.parse('2026-12-27T00:00Z'),
  },
]

/** The events running at `t`, in Unix milliseconds. */
export const eventsAt = (t: number): WplaceEvent[] =>
  EVENTS.filter(({ start, end }) => t >= start && t < end)
