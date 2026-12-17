//! Just enough of a Mapbox Vector Tile (spec 2.1) decoder for [`super`]: a tile's layers, their
//! features' tags, and each feature's geometry as a path in output pixels. It borrows the tile's
//! bytes throughout, so a tile costs little beyond them.

use anyhow::{Context, bail, ensure};
use tiny_skia::{Path, PathBuilder};

/// One field of a protobuf message.
enum Wire<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Fixed64([u8; 8]),
    Fixed32([u8; 4]),
}

/// Reads the fields of one protobuf message in order.
struct Message<'a> {
    bytes: &'a [u8],
}

impl<'a> Message<'a> {
    fn varint(&mut self) -> anyhow::Result<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let (&byte, rest) = self.bytes.split_first().context("a varint runs past its message")?;
            self.bytes = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        bail!("a varint runs past 64 bits")
    }

    fn take<const N: usize>(&mut self) -> anyhow::Result<[u8; N]> {
        let (head, rest) = self.bytes.split_first_chunk::<N>().context("a fixed field runs past its message")?;
        self.bytes = rest;
        Ok(*head)
    }

    /// The next field's number and value; `None` at the message's end.
    fn field(&mut self) -> anyhow::Result<Option<(u64, Wire<'a>)>> {
        if self.bytes.is_empty() {
            return Ok(None);
        }
        let key = self.varint()?;
        let wire = match key & 7 {
            0 => Wire::Varint(self.varint()?),
            1 => Wire::Fixed64(self.take()?),
            2 => {
                let len = usize::try_from(self.varint()?)?;
                let (bytes, rest) = self.bytes.split_at_checked(len).context("a field runs past its message")?;
                self.bytes = rest;
                Wire::Bytes(bytes)
            }
            5 => Wire::Fixed32(self.take()?),
            other => bail!("unsupported protobuf wire type {other}"),
        };
        Ok(Some((key >> 3, wire)))
    }
}

/// A packed run of varints.
fn varints(bytes: &[u8]) -> impl Iterator<Item = anyhow::Result<u64>> + '_ {
    let mut message = Message { bytes };
    std::iter::from_fn(move || (!message.bytes.is_empty()).then(|| message.varint()))
}

/// A tag's value, as far as a style compares it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value<'a> {
    Str(&'a str),
    Num(f64),
    Bool(bool),
}

impl<'a> Value<'a> {
    fn parse(bytes: &'a [u8]) -> anyhow::Result<Self> {
        let mut message = Message { bytes };
        let mut value = Value::Bool(false);
        while let Some((field, wire)) = message.field()? {
            value = match (field, wire) {
                (1, Wire::Bytes(text)) => Value::Str(std::str::from_utf8(text)?),
                (2, Wire::Fixed32(v)) => Value::Num(f64::from(f32::from_le_bytes(v))),
                (3, Wire::Fixed64(v)) => Value::Num(f64::from_le_bytes(v)),
                (4, Wire::Varint(v)) => Value::Num(v as i64 as f64),
                (5, Wire::Varint(v)) => Value::Num(v as f64),
                (6, Wire::Varint(v)) => Value::Num(zigzag(v) as f64),
                (7, Wire::Varint(v)) => Value::Bool(v != 0),
                _ => continue,
            };
        }
        Ok(value)
    }
}

fn zigzag(v: u64) -> i64 {
    (v >> 1) as i64 ^ -((v & 1) as i64)
}

/// The geometry type of a feature.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Point,
    Line,
    Polygon,
}

pub struct Layer<'a> {
    pub name: &'a str,
    /// Tile units along a side.
    pub extent: u32,
    keys: Vec<&'a str>,
    values: Vec<Value<'a>>,
    features: Vec<&'a [u8]>,
}

pub struct Feature<'a> {
    layer: &'a Layer<'a>,
    pub kind: Option<Kind>,
    tags: &'a [u8],
    geometry: &'a [u8],
}

/// The layers of the tile `bytes` (uncompressed).
pub fn layers(bytes: &[u8]) -> anyhow::Result<Vec<Layer<'_>>> {
    let mut tile = Message { bytes };
    let mut layers = Vec::new();
    while let Some((field, wire)) = tile.field()? {
        if let (3, Wire::Bytes(layer)) = (field, wire) {
            layers.push(Layer::parse(layer)?);
        }
    }
    Ok(layers)
}

impl<'a> Layer<'a> {
    fn parse(bytes: &'a [u8]) -> anyhow::Result<Self> {
        let mut message = Message { bytes };
        let mut layer = Layer { name: "", extent: 4096, keys: Vec::new(), values: Vec::new(), features: Vec::new() };
        while let Some((field, wire)) = message.field()? {
            match (field, wire) {
                (1, Wire::Bytes(name)) => layer.name = std::str::from_utf8(name)?,
                (2, Wire::Bytes(feature)) => layer.features.push(feature),
                (3, Wire::Bytes(key)) => layer.keys.push(std::str::from_utf8(key)?),
                (4, Wire::Bytes(value)) => layer.values.push(Value::parse(value)?),
                (5, Wire::Varint(extent)) => layer.extent = u32::try_from(extent)?,
                _ => {}
            }
        }
        ensure!(layer.extent > 0, "a tile layer needs a positive extent");
        Ok(layer)
    }

    pub fn features(&self) -> impl Iterator<Item = anyhow::Result<Feature<'_>>> {
        self.features.iter().map(|bytes| {
            let mut message = Message { bytes };
            let mut feature = Feature { layer: self, kind: None, tags: &[], geometry: &[] };
            while let Some((field, wire)) = message.field()? {
                match (field, wire) {
                    (2, Wire::Bytes(tags)) => feature.tags = tags,
                    (3, Wire::Varint(kind)) => {
                        feature.kind = match kind {
                            1 => Some(Kind::Point),
                            2 => Some(Kind::Line),
                            3 => Some(Kind::Polygon),
                            _ => None,
                        }
                    }
                    (4, Wire::Bytes(geometry)) => feature.geometry = geometry,
                    _ => {}
                }
            }
            Ok(feature)
        })
    }
}

impl<'a> Feature<'a> {
    /// The value tagged `key`, if any. A malformed tag reads as missing.
    pub fn get(&self, key: &str) -> Option<Value<'a>> {
        let mut tags = varints(self.tags);
        while let (Some(Ok(k)), Some(Ok(v))) = (tags.next(), tags.next()) {
            if self.layer.keys.get(k as usize) == Some(&key) {
                return self.layer.values.get(v as usize).copied();
            }
        }
        None
    }

    /// The geometry as a path, tile unit `(u, v)` at pixel `(x + u * scale, y + v * scale)`;
    /// `None` when it draws nothing. Polygon rings close.
    pub fn path(&self, x: f32, y: f32, scale: f32) -> anyhow::Result<Option<Path>> {
        let mut builder = PathBuilder::new();
        let mut commands = varints(self.geometry);
        let (mut u, mut v) = (0i64, 0i64);
        while let Some(command) = commands.next() {
            let command = command?;
            let (id, count) = (command & 7, command >> 3);
            if id == 7 {
                builder.close();
                continue;
            }
            for _ in 0..count {
                let mut delta = || -> anyhow::Result<i64> { Ok(zigzag(commands.next().context("a geometry command lacks its point")??)) };
                u += delta()?;
                v += delta()?;
                let at = (x + u as f32 * scale, y + v as f32 * scale);
                match id {
                    1 => builder.move_to(at.0, at.1),
                    2 => builder.line_to(at.0, at.1),
                    other => bail!("unknown geometry command {other}"),
                }
            }
        }
        Ok(builder.finish())
    }
}
