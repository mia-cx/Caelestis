//! Level 0's keyframes decoded straight to palette indices.
//!
//! Our encoder writes a level-0 page as lossless WebP (VP8L, RFC 9649) with one transform,
//! colour indexing, and Huffman codes that give red, blue and alpha one symbol each. A pixel
//! is then its green byte alone: an index into the stream's own palette, which maps to ours
//! once. [`decode_indices`] writes those indices straight out and never builds RGBA, so its
//! LZ77 copies move a byte a pixel rather than four. On real pages it is about 2.8× faster
//! than image-webp followed by [`Lookup`]'s RGBA → index conversion.
//!
//! Any other stream, and any damaged one, gives `None`, and the caller decodes it with
//! image-webp. Where the two decoders' readings of the spec differ, this one gives `None`
//! too, so whatever it returns is what image-webp would.

use wpa_pyramid::{PAGE, PAGE_SAMPLES};

use crate::keyframe::Lookup;

/// A page's width and height.
const SIDE: usize = PAGE as usize;
/// The VP8L signature byte.
const SIGNATURE: u32 = 0x2f;
const COLOUR_INDEXING: u32 = 3;
/// libwebp writes at most this many Huffman groups (`MAX_HUFF_IMAGE_SIZE`). More would cost
/// 5 KB of tables each, so they fall back.
const MAX_GROUPS: usize = 2600;
const MAX_CACHE_BITS: u32 = 11;
/// A colour-cache slot that nothing has filled yet.
const EMPTY: u16 = u16::MAX;

/// Decode a level-0 keyframe, a whole WebP file, to indices on `palette`, when it has the
/// shape described above. `None` means decode it the general way.
pub fn decode_indices(webp: &[u8], palette: &[[u8; 4]]) -> Option<Box<[u8]>> {
    let mut b = Bits::new(vp8l_chunk(webp)?);
    let alpha = header(&mut b)?;
    if b.read(1) != 1 || b.read(2) != COLOUR_INDEXING {
        return None;
    }
    let colours = b.read(8) as usize + 1;
    let deltas = decode_argb(&mut b, colours, 1)?;
    if b.read(1) != 0 {
        return None; // a second transform
    }
    // A palette of 16 colours or fewer packs 2, 4 or 8 indices into each green.
    let pack_bits = match colours {
        0..=2 => 3,
        3..=4 => 2,
        5..=16 => 1,
        _ => 0,
    };
    let xsize = sub_size(SIDE, pack_bits);
    let cache_bits = read_cache_bits(&mut b)?;
    let codes = read_codes(&mut b, xsize, SIDE, cache_bits)?;
    let literal = codes.groups[0].literal?;
    if codes.groups.iter().any(|g| g.literal != Some(literal)) {
        return None;
    }

    // The stream's palette as our indices. Each entry is coded as its difference from the
    // last; indices past its end read as transparent black.
    let mut own = Vec::with_capacity(256);
    let mut colour = 0;
    for &delta in &deltas {
        colour = add_pixels(colour, delta);
        own.push(colour);
    }
    // Every index a green can hold: 2, 4, 16 or 256.
    own.resize(1 << (8 >> pack_bits), 0);
    let lookup = Lookup::new(palette);
    let map = own
        .iter()
        .map(|&argb| {
            let [blue, green, red, a] = argb.to_le_bytes();
            // A stream without alpha reads as opaque throughout.
            lookup.index(u32::from_le_bytes([red, green, blue, if alpha { a } else { u8::MAX }]))
        })
        .collect::<Option<Vec<u8>>>()?;

    let mut out = vec![0; PAGE_SAMPLES];
    if pack_bits == 0 {
        // The colour cache hashes the pixel each byte stands for, so a byte must stand for
        // one palette entry.
        let mut seen = [false; 256];
        if map[..colours].iter().any(|&i| std::mem::replace(&mut seen[usize::from(i)], true)) {
            return None;
        }
        decode_greens(&mut b, &codes, SIDE, literal, &map[..colours], &mut out)?;
    } else {
        let identity: Vec<u8> = (0..=u8::MAX).collect();
        let mut packed = vec![0; xsize * SIDE];
        decode_greens(&mut b, &codes, xsize, literal, &identity, &mut packed)?;
        unpack(&packed, xsize, pack_bits, &map, &mut out);
    }
    b.check()?;
    Some(out.into())
}

/// The VP8L chunk of a simple-format lossless WebP file.
fn vp8l_chunk(webp: &[u8]) -> Option<&[u8]> {
    if webp.get(..4)? != b"RIFF" || webp.get(8..16)? != b"WEBPVP8L" {
        return None;
    }
    let len = u32::from_le_bytes(webp.get(16..20)?.try_into().ok()?) as usize;
    webp.get(20..20usize.checked_add(len)?)
}

/// Read the VP8L header of a page: whether it uses alpha.
fn header(b: &mut Bits) -> Option<bool> {
    let signature = b.read(8);
    let width = b.read(14) as usize + 1;
    let height = b.read(14) as usize + 1;
    let alpha = b.read(1) == 1;
    let version = b.read(3);
    (signature == SIGNATURE && (width, height) == (SIDE, SIDE) && version == 0).then_some(alpha)
}

// ---------- bits ----------

/// The stream's bits, least significant first, in a 64-bit buffer. Past the end it reads
/// zeros, and [`Bits::check`] fails if any were consumed.
struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
    buf: u64,
    /// Bits in `buf`.
    n: u32,
    /// Zero bytes fed in past the end.
    over: usize,
}

impl<'a> Bits<'a> {
    fn new(data: &'a [u8]) -> Self {
        let mut b = Bits { data, pos: 0, buf: 0, n: 0, over: 0 };
        b.refill();
        b
    }

    /// Fill `buf` to at least 56 bits.
    #[inline(always)]
    fn refill(&mut self) {
        let Some(&word) = self.data.get(self.pos..).and_then(<[u8]>::first_chunk::<8>) else {
            return self.refill_slow();
        };
        self.buf |= u64::from_le_bytes(word) << self.n;
        let take = (63 - self.n) >> 3;
        self.pos += take as usize;
        self.n += take * 8;
    }

    #[inline(never)]
    fn refill_slow(&mut self) {
        while self.n <= 56 {
            let byte = self.data.get(self.pos).copied().unwrap_or_else(|| {
                self.over += 1;
                0
            });
            self.pos += 1;
            self.buf |= u64::from(byte) << self.n;
            self.n += 8;
        }
    }

    #[inline(always)]
    fn skip(&mut self, k: u32) {
        self.buf >>= k;
        self.n -= k;
    }

    /// Read `k` ≤ 32 bits.
    #[inline(always)]
    fn read(&mut self, k: u32) -> u32 {
        if self.n < k {
            self.refill();
        }
        let v = (self.buf & ((1u64 << k) - 1)) as u32;
        self.skip(k);
        v
    }

    /// Whether every bit read was in the stream: zeros fed past the end are still in `buf`.
    fn check(&self) -> Option<()> {
        (self.over <= (self.n / 8) as usize).then_some(())
    }

    /// Bits read so far.
    #[inline(always)]
    fn consumed(&self) -> usize {
        self.pos * 8 - self.n as usize
    }
}

/// The most bits a backward copy (length and distance) may take. image-webp reads one from
/// the at least 56 bits it buffers before each code and rejects a longer one, so a longer copy
/// falls back to it.
const COPY_BITS: usize = 56;

// ---------- Huffman codes ----------

/// Bits the root table resolves; longer codes continue in a subtable.
const ROOT: u32 = 8;
const ROOT_MASK: u32 = (1 << ROOT) - 1;
const MAX_LEN: usize = 15;

/// A Huffman code as lookup tables: a root of `1 << ROOT` entries, then subtables. Each
/// entry is its code's length (high 16 bits) and symbol (low 16). A root entry longer than
/// `ROOT` instead points at a subtable, as its index bits and offset.
struct Huff {
    table: Vec<u32>,
    /// The only symbol, when there is one: reading it takes no bits.
    single: Option<u16>,
}

fn entry(bits: u32, value: u32) -> u32 {
    (bits << 16) | value
}

/// The next code of length `len`, bit-reversed, after `key`.
fn next_key(key: u32, len: u32) -> u32 {
    let mut step = 1 << (len - 1);
    while key & step != 0 {
        step >>= 1;
    }
    if step == 0 { key } else { (key & (step - 1)) + step }
}

/// Fill every `step`th entry of `table[at..at + end]` with `value`.
fn replicate(table: &mut [u32], at: usize, step: usize, end: usize, value: u32) {
    for i in (0..end).step_by(step) {
        table[at + i] = value;
    }
}

impl Huff {
    /// Build a code from each symbol's code length (0: unused). Only complete codes build.
    fn build(lengths: &[u8]) -> Option<Huff> {
        let mut count = [0i32; MAX_LEN + 1];
        for &l in lengths {
            count[usize::from(l)] += 1;
        }
        let used = lengths.len() - count[0] as usize;
        let mut offset = [0usize; MAX_LEN + 1];
        for len in 1..MAX_LEN {
            offset[len + 1] = offset[len] + count[len] as usize;
        }
        let mut sorted = vec![0u16; used];
        for (s, &l) in lengths.iter().enumerate().filter(|(_, l)| **l > 0) {
            sorted[offset[usize::from(l)]] = s as u16;
            offset[usize::from(l)] += 1;
        }
        match sorted[..] {
            [] => return None,
            [s] => return Some(Huff { table: vec![entry(0, u32::from(s)); 1 << ROOT], single: Some(s) }),
            _ => {}
        }
        let mut table = vec![0u32; 1 << ROOT];
        let mut symbols = sorted.iter().map(|&s| u32::from(s));
        let mut key = 0u32;
        // Codes still open at the current length; below zero, the code is oversubscribed.
        let mut open: i32 = 1;
        for len in 1..=ROOT {
            open = (open << 1) - count[len as usize];
            if open < 0 {
                return None;
            }
            for _ in 0..count[len as usize] {
                replicate(&mut table, key as usize, 1 << len, 1 << ROOT, entry(len, symbols.next()?));
                key = next_key(key, len);
            }
        }
        let mut low = u32::MAX; // the root entry of the current subtable
        let mut sub = 0usize; // where it starts
        let mut sub_size = 1usize << ROOT;
        for len in ROOT + 1..=MAX_LEN as u32 {
            open = (open << 1) - count[len as usize];
            if open < 0 {
                return None;
            }
            while count[len as usize] > 0 {
                if key & ROOT_MASK != low {
                    sub += sub_size;
                    // Size it for the codes left that share its prefix.
                    let mut l = len as usize;
                    let mut left = 1i32 << (l - ROOT as usize);
                    while l < MAX_LEN {
                        left -= count[l];
                        if left <= 0 {
                            break;
                        }
                        l += 1;
                        left <<= 1;
                    }
                    let bits = l as u32 - ROOT;
                    sub_size = 1 << bits;
                    table.resize(sub + sub_size, 0);
                    low = key & ROOT_MASK;
                    table[low as usize] = entry(bits + ROOT, (sub - low as usize) as u32);
                }
                let at = sub + (key >> ROOT) as usize;
                replicate(&mut table, at, 1 << (len - ROOT), sub_size, entry(len - ROOT, symbols.next()?));
                count[len as usize] -= 1;
                key = next_key(key, len);
            }
        }
        (open == 0).then_some(Huff { table, single: None })
    }

    /// Read a symbol; `b` must hold at least `MAX_LEN` bits.
    #[inline(always)]
    fn read(&self, b: &mut Bits) -> Option<usize> {
        let v = b.buf as u32;
        let mut e = *self.table.get((v & ROOT_MASK) as usize)?;
        if e >> 16 > ROOT {
            b.skip(ROOT);
            let sub_mask = (1 << ((e >> 16) - ROOT)) - 1;
            let at = (v & ROOT_MASK) + (e & 0xffff) + ((v >> ROOT) & sub_mask);
            e = *self.table.get(at as usize)?;
        }
        b.skip(e >> 16);
        Some((e & 0xffff) as usize)
    }
}

const CODE_LENGTH_ORDER: [usize; 19] = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
/// Code-length codes 16, 17 and 18: extra bits and the repeat count they start from.
const REPEATS: [(u32, usize); 3] = [(2, 3), (3, 3), (7, 11)];

/// Read one Huffman code over `alphabet` symbols.
fn read_code(b: &mut Bits, alphabet: usize) -> Option<Huff> {
    let mut lengths = vec![0u8; alphabet];
    if b.read(1) == 1 {
        // A simple code: one or two symbols.
        let two = b.read(1) == 1;
        let first_bits = if b.read(1) == 1 { 8 } else { 1 };
        let s0 = b.read(first_bits) as usize;
        *lengths.get_mut(s0)? = 1;
        if two {
            let s1 = b.read(8) as usize;
            // image-webp gives bit 0 to the first symbol, the spec to the lower: they agree
            // only when the first is lower.
            if s1 <= s0 {
                return None;
            }
            *lengths.get_mut(s1)? = 1;
        }
        return Huff::build(&lengths);
    }
    let mut code_lengths = [0u8; 19];
    let n = b.read(4) as usize + 4;
    for &i in &CODE_LENGTH_ORDER[..n] {
        code_lengths[i] = b.read(3) as u8;
    }
    let code = Huff::build(&code_lengths)?;
    let mut max = if b.read(1) == 1 {
        let nbits = 2 + 2 * b.read(3);
        let max = 2 + b.read(nbits) as usize;
        (max <= alphabet).then_some(max)?
    } else {
        alphabet
    };
    let mut prev = 8u8;
    let mut s = 0;
    while s < alphabet && max > 0 {
        max -= 1;
        b.refill();
        match code.read(b)? {
            l @ 0..16 => {
                lengths[s] = l as u8;
                s += 1;
                if l != 0 {
                    prev = l as u8;
                }
            }
            c => {
                let (extra, from) = REPEATS[c - 16];
                let repeat = from + b.read(extra) as usize;
                let value = if c == 16 { prev } else { 0 };
                lengths.get_mut(s..s + repeat)?.fill(value);
                s += repeat;
            }
        }
    }
    Huff::build(&lengths)
}

const GREEN: usize = 0;
const RED: usize = 1;
const BLUE: usize = 2;
const ALPHA: usize = 3;
const DIST: usize = 4;

/// The five codes a block of pixels reads with.
struct Group {
    codes: [Huff; 5],
    /// When red, blue and alpha have one symbol each: those channels as ARGB, so a literal
    /// is `literal | green << 8`.
    literal: Option<u32>,
}

fn read_group(b: &mut Bits, cache_bits: u32) -> Option<Group> {
    let codes = [
        read_code(b, 256 + 24 + cache_size(cache_bits))?,
        read_code(b, 256)?,
        read_code(b, 256)?,
        read_code(b, 256)?,
        read_code(b, 40)?,
    ];
    let literal = match (codes[RED].single, codes[BLUE].single, codes[ALPHA].single) {
        (Some(r), Some(b), Some(a)) => Some((u32::from(a) << 24) | (u32::from(r) << 16) | u32::from(b)),
        _ => None,
    };
    Some(Group { codes, literal })
}

/// The main image's codes: its groups, and which block of pixels reads with which.
struct Codes {
    groups: Vec<Group>,
    /// Each block's group, `meta_xsize` blocks a row; empty when there is one group.
    meta: Vec<u16>,
    /// A block is `1 << bits` pixels square.
    bits: u32,
    meta_xsize: usize,
    /// A column where a new block starts has none of these bits set.
    mask: usize,
    cache_bits: u32,
}

impl Codes {
    /// The group of the pixel at `col`, `row`, which must be in the image.
    fn group(&self, col: usize, row: usize) -> &Group {
        if self.meta.is_empty() {
            return &self.groups[0];
        }
        let m = self.meta[(row >> self.bits) * self.meta_xsize + (col >> self.bits)];
        &self.groups[usize::from(m)]
    }
}

fn read_codes(b: &mut Bits, xsize: usize, ysize: usize, cache_bits: u32) -> Option<Codes> {
    let (bits, meta_xsize, meta) = if b.read(1) == 1 {
        let bits = b.read(3) + 2;
        let meta_xsize = sub_size(xsize, bits);
        let image = decode_argb(b, meta_xsize, sub_size(ysize, bits))?;
        (bits, meta_xsize, image.iter().map(|&p| (p >> 8) as u16).collect())
    } else {
        (0, 0, Vec::new())
    };
    let count = meta.iter().max().map_or(1, |&m: &u16| usize::from(m) + 1);
    if count > MAX_GROUPS {
        return None;
    }
    let groups = (0..count).map(|_| read_group(b, cache_bits)).collect::<Option<_>>()?;
    let mask = if bits == 0 { usize::MAX } else { (1 << bits) - 1 };
    Some(Codes { groups, meta, bits, meta_xsize, mask, cache_bits })
}

fn read_cache_bits(b: &mut Bits) -> Option<u32> {
    if b.read(1) == 0 {
        return Some(0);
    }
    let bits = b.read(4);
    (1..=MAX_CACHE_BITS).contains(&bits).then_some(bits)
}

fn cache_size(bits: u32) -> usize {
    if bits == 0 { 0 } else { 1 << bits }
}

/// A colour's slot in a cache of `bits` > 0 bits.
fn cache_key(argb: u32, bits: u32) -> usize {
    (0x1e35a7bd_u32.wrapping_mul(argb) >> (32 - bits)) as usize
}

fn sub_size(size: usize, bits: u32) -> usize {
    (size + (1 << bits) - 1) >> bits
}

fn add_pixels(a: u32, b: u32) -> u32 {
    let ag = (a & 0xff00ff00).wrapping_add(b & 0xff00ff00) & 0xff00ff00;
    let rb = (a & 0x00ff00ff).wrapping_add(b & 0x00ff00ff) & 0x00ff00ff;
    ag | rb
}

// ---------- pixels ----------

/// A copy's length, or its distance code, from its prefix code.
#[inline(always)]
fn copy_len(b: &mut Bits, prefix: usize) -> usize {
    if prefix < 4 {
        return prefix + 1;
    }
    let extra = (prefix as u32 - 2) >> 1;
    let offset = (2 + (prefix & 1)) << extra;
    offset + b.read(extra) as usize + 1
}

/// Distance codes 1–120 name nearby pixels as (x, y) offsets.
#[rustfmt::skip]
const DISTANCE_MAP: [(i8, i8); 120] = [
    (0, 1),  (1, 0),  (1, 1),  (-1, 1), (0, 2),  (2, 0),  (1, 2),  (-1, 2),
    (2, 1),  (-2, 1), (2, 2),  (-2, 2), (0, 3),  (3, 0),  (1, 3),  (-1, 3),
    (3, 1),  (-3, 1), (2, 3),  (-2, 3), (3, 2),  (-3, 2), (0, 4),  (4, 0),
    (1, 4),  (-1, 4), (4, 1),  (-4, 1), (3, 3),  (-3, 3), (2, 4),  (-2, 4),
    (4, 2),  (-4, 2), (0, 5),  (3, 4),  (-3, 4), (4, 3),  (-4, 3), (5, 0),
    (1, 5),  (-1, 5), (5, 1),  (-5, 1), (2, 5),  (-2, 5), (5, 2),  (-5, 2),
    (4, 4),  (-4, 4), (3, 5),  (-3, 5), (5, 3),  (-5, 3), (0, 6),  (6, 0),
    (1, 6),  (-1, 6), (6, 1),  (-6, 1), (2, 6),  (-2, 6), (6, 2),  (-6, 2),
    (4, 5),  (-4, 5), (5, 4),  (-5, 4), (3, 6),  (-3, 6), (6, 3),  (-6, 3),
    (0, 7),  (7, 0),  (1, 7),  (-1, 7), (5, 5),  (-5, 5), (7, 1),  (-7, 1),
    (4, 6),  (-4, 6), (6, 4),  (-6, 4), (2, 7),  (-2, 7), (7, 2),  (-7, 2),
    (3, 7),  (-3, 7), (7, 3),  (-7, 3), (5, 6),  (-5, 6), (6, 5),  (-6, 5),
    (8, 0),  (4, 7),  (-4, 7), (7, 4),  (-7, 4), (8, 1),  (8, 2),  (6, 6),
    (-6, 6), (8, 3),  (5, 7),  (-5, 7), (7, 5),  (-7, 5), (8, 4),  (6, 7),
    (-6, 7), (7, 6),  (-7, 6), (8, 5),  (7, 7),  (-7, 7), (8, 6),  (8, 7)
];

/// Read a copy's distance in pixels, in an image `xsize` wide.
#[inline(always)]
fn read_distance(b: &mut Bits, dist: &Huff, xsize: usize) -> Option<usize> {
    if b.n < 32 {
        b.refill();
    }
    let prefix = dist.read(b)?;
    let code = copy_len(b, prefix);
    if code > DISTANCE_MAP.len() {
        return Some(code - DISTANCE_MAP.len());
    }
    let (x, y) = DISTANCE_MAP[code - 1];
    Some((isize::from(x) + isize::from(y) * xsize as isize).max(1) as usize)
}

/// Decode an entropy-coded ARGB image of `width × height` pixels that has no transforms or
/// groups of its own: the palette, or the map of which block reads with which group.
fn decode_argb(b: &mut Bits, width: usize, height: usize) -> Option<Vec<u32>> {
    let cache_bits = read_cache_bits(b)?;
    let group = read_group(b, cache_bits)?;
    let [green, red, blue, alpha, dist] = &group.codes;
    let total = width * height;
    let mut out = Vec::with_capacity(total);
    // `None` for a slot nothing has filled: image-webp reads it as 0 but never stores a pixel
    // read from the cache back into it, which filling from `out` would.
    let mut cache = vec![None; cache_size(cache_bits)];
    let mut cached = 0; // pixels the cache holds
    while out.len() < total {
        let pos = out.len();
        if b.n < 32 {
            b.refill();
        }
        let start = b.consumed();
        let code = green.read(b)?;
        if code < 256 {
            let r = red.read(b)? as u32;
            b.refill();
            let (bl, a) = (blue.read(b)? as u32, alpha.read(b)? as u32);
            out.push((a << 24) | (r << 16) | ((code as u32) << 8) | bl);
        } else if code < 280 {
            let len = copy_len(b, code - 256);
            let dist = read_distance(b, dist, width)?;
            if dist > pos || len > total - pos || b.consumed() - start > COPY_BITS {
                return None;
            }
            for i in pos - dist..pos - dist + len {
                out.push(out[i]);
            }
        } else {
            // The cache only matters when read, so fill it then.
            for &p in &out[cached..] {
                cache[cache_key(p, cache_bits)] = Some(p);
            }
            cached = pos;
            out.push((*cache.get(code - 280)?)?);
        }
    }
    Some(out)
}

/// Decode the main image's pixels, each its green alone (`literal | green << 8`), as
/// `map[green]`, one byte a pixel. A literal green past `map` gives `None`, and `map` must be
/// one-to-one, so the colour cache can hash the pixel a byte stands for.
fn decode_greens(b: &mut Bits, codes: &Codes, width: usize, literal: u32, map: &[u8], out: &mut [u8]) -> Option<()> {
    let total = out.len();
    let mut slot = [0u16; 256];
    if codes.cache_bits > 0 {
        for (green, &byte) in map.iter().enumerate() {
            slot[usize::from(byte)] = cache_key(literal | (green as u32) << 8, codes.cache_bits) as u16;
        }
    }
    let mut cache = [EMPTY; 1 << MAX_CACHE_BITS];
    let mut cached = 0; // bytes the cache holds
    let (mut pos, mut col, mut row) = (0, 0, 0);
    let mut group = codes.group(0, 0);
    while pos < total {
        if col & codes.mask == 0 {
            group = codes.group(col, row);
        }
        if b.n < 32 {
            b.refill();
        }
        let start = b.consumed();
        let code = group.codes[GREEN].read(b)?;
        if code < 256 {
            out[pos] = *map.get(code)?;
            pos += 1;
            col += 1;
        } else if code < 280 {
            let len = copy_len(b, code - 256);
            let dist = read_distance(b, &group.codes[DIST], width)?;
            if dist > pos || len > total - pos || b.consumed() - start > COPY_BITS {
                return None;
            }
            if dist == 1 {
                let v = out[pos - 1];
                out[pos..pos + len].fill(v);
            } else if dist >= len {
                out.copy_within(pos - dist..pos - dist + len, pos);
            } else {
                for i in pos..pos + len {
                    out[i] = out[i - dist];
                }
            }
            pos += len;
            col += len;
            while col >= width {
                col -= width;
                row += 1;
            }
            if pos < total && col & codes.mask != 0 {
                group = codes.group(col, row);
            }
            continue;
        } else {
            // The cache only matters when read, so fill it then.
            for &byte in &out[cached..pos] {
                cache[usize::from(slot[usize::from(byte)])] = u16::from(byte);
            }
            cached = pos;
            let byte = *cache.get(code - 280)?;
            // An empty slot reads as ARGB 0, which no byte stands for.
            out[pos] = u8::try_from(byte).ok()?;
            pos += 1;
            col += 1;
        }
        if col == width {
            col = 0;
            row += 1;
        }
    }
    Some(())
}

/// Spread greens packing `8 >> pack_bits`-bit indices, `xsize` a row, into one index a
/// pixel through `map`.
fn unpack(packed: &[u8], xsize: usize, pack_bits: u32, map: &[u8], out: &mut [u8]) {
    let per = 1 << pack_bits;
    let bits = 8 >> pack_bits;
    let mask = (1 << bits) - 1;
    for (src, dst) in packed.chunks_exact(xsize).zip(out.chunks_exact_mut(SIDE)) {
        for (x, o) in dst.iter_mut().enumerate() {
            let shift = (x % per) as u32 * bits;
            *o = map[usize::from(src[x / per] >> shift) & mask];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keyframe::{decode_general, encode};

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    /// The archive's palette, which the real pages in `fixtures` index.
    fn palette() -> Vec<[u8; 4]> {
        let flat = fixture("palette.bin");
        flat.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect()
    }

    fn xorshift(mut seed: u64) -> impl FnMut() -> usize {
        move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed as usize
        }
    }

    #[test]
    fn real_pages_decode_as_image_webp_decodes_them() {
        let palette = palette();
        for name in ["berlin-1096-667.webp", "tokyo-1814-805.webp"] {
            let webp = fixture(name);
            let fast = decode_indices(&webp, &palette).expect("a real page takes the fast path");
            assert!(fast == decode_general(&webp, 1, &palette).unwrap(), "{name}");
        }
    }

    #[test]
    fn pages_of_every_packing_width_decode_to_what_was_encoded() {
        // 1–2, 3–4 and 5–16 colours pack 8, 4 and 2 indices a green; 17 and up, one.
        let palette = palette();
        let mut rand = xorshift(7);
        for colours in [1, 2, 3, 4, 5, 16, 17, 64] {
            for noise in [false, true] {
                // Smooth bands from transparent up favour copies; noise favours literals
                // and the colour cache, and from the palette's top down, leaves out
                // transparent below 64 colours, so the page is opaque.
                let state: Vec<u8> = (0..PAGE_SAMPLES)
                    .map(|i| match noise {
                        false => (i / SIDE / 50 + i % SIDE / 37) % colours,
                        true => 64 - colours + rand() % colours,
                    } as u8)
                    .collect();
                let webp = encode(&state, 1, &palette).unwrap();
                let fast = decode_indices(&webp, &palette)
                    .unwrap_or_else(|| panic!("{colours} colours, noise {noise}: no fast path"));
                assert!(*fast == state[..], "{colours} colours, noise {noise}");
            }
        }
    }

    #[test]
    fn damaged_pages_fall_back_or_decode_as_image_webp_decodes_them() {
        let palette = palette();
        let page = fixture("berlin-1096-667.webp");
        let mut rand = xorshift(11);
        for i in 0..64 {
            let mut damaged = page.clone();
            if i % 2 == 0 {
                damaged.truncate(rand() % page.len());
            } else {
                damaged[20 + rand() % (page.len() - 20)] ^= 1 << (rand() % 8);
            }
            if let Some(fast) = decode_indices(&damaged, &palette) {
                assert!(Some(fast) == decode_general(&damaged, 1, &palette).ok(), "damage {i}");
            }
        }
    }

    /// Streams the fuzz target found where the decoders disagreed: a palette that reads an
    /// empty colour-cache slot, and a copy longer than image-webp reads at once.
    #[test]
    fn streams_the_decoders_once_disagreed_on_fall_back_or_match() {
        let palette = palette();
        for name in ["empty-cache-slot.webp", "long-copy.webp"] {
            let webp = fixture(name);
            if let Some(fast) = decode_indices(&webp, &palette) {
                assert!(Some(fast) == decode_general(&webp, 1, &palette).ok(), "{name}");
            }
        }
    }
}
