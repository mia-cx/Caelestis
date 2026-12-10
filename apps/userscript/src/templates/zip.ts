import { crc32 } from '@caelestis/shared'

/**
 * Reading the ZIP archives that batch tools such as Ditherette export: stored or deflated entries,
 * UTF-8 names, no Zip64 and no encryption. Only the central directory is read up front; each entry
 * reads its own bytes from the archive when asked, so one damaged entry fails alone.
 */

const END_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const END_SIZE = 22
const CENTRAL_SIZE = 46
const LOCAL_SIZE = 30
const MAX_ARCHIVE_COMMENT = 0xffff
const ZIP64_MARKER = 0xffffffff
const ENCRYPTED_FLAG = 0x0001
const STORED = 0
const DEFLATED = 8

export interface ZipEntry {
  /** The path inside the archive, `/`-separated. Directories end in `/`. */
  readonly path: string
  /** The size its header declares once uncompressed. `read` refuses any other. */
  readonly size: number
  /** The entry's bytes, checked against their CRC. Rejects when the entry cannot be read. */
  readonly read: () => Promise<Blob>
}

interface EntryHeader {
  readonly flags: number
  readonly method: number
  readonly crc: number
  readonly compressedSize: number
  readonly size: number
  readonly localOffset: number
}

const damaged = (): Error => new Error('the archive is damaged')

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const bytesOf = async (blob: Blob): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await blob.arrayBuffer())

/** Inflate raw deflate data, refusing to produce more than the `size` its header declares. */
const inflate = async (compressed: Blob, size: number): Promise<Uint8Array<ArrayBuffer>> => {
  const out = new Uint8Array(size)
  let length = 0
  const reader = compressed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    if (length + value.length > size) {
      await reader.cancel()
      throw damaged()
    }
    out.set(value, length)
    length += value.length
  }
}

const readEntry = async (archive: Blob, header: EntryHeader): Promise<Blob> => {
  if (header.flags & ENCRYPTED_FLAG) throw new Error('the file is encrypted')
  if (header.method !== STORED && header.method !== DEFLATED)
    throw new Error('the file is compressed in a way Caelestis cannot read')
  const local = viewOf(
    await bytesOf(archive.slice(header.localOffset, header.localOffset + LOCAL_SIZE)),
  )
  if (local.byteLength < LOCAL_SIZE || local.getUint32(0, true) !== LOCAL_SIGNATURE) throw damaged()
  const start =
    header.localOffset + LOCAL_SIZE + local.getUint16(26, true) + local.getUint16(28, true)
  const compressed = archive.slice(start, start + header.compressedSize)
  if (compressed.size !== header.compressedSize) throw damaged()
  const bytes =
    header.method === STORED ? await bytesOf(compressed) : await inflate(compressed, header.size)
  if (bytes.length !== header.size || crc32(bytes) !== header.crc) throw damaged()
  return new Blob([bytes])
}

/**
 * The entries of a ZIP archive, in the order its central directory lists them. Throws when the
 * archive itself cannot be read, holds more than `maxEntries` entries, or needs Zip64.
 */
export const zipEntries = async (archive: Blob, maxEntries: number): Promise<ZipEntry[]> => {
  const tailStart = Math.max(0, archive.size - END_SIZE - MAX_ARCHIVE_COMMENT)
  const tail = viewOf(await bytesOf(archive.slice(tailStart)))
  let end = tail.byteLength - END_SIZE
  while (end >= 0 && tail.getUint32(end, true) !== END_SIGNATURE) end--
  if (end < 0) throw new Error('the file is not a ZIP archive')

  const count = tail.getUint16(end + 10, true)
  const directorySize = tail.getUint32(end + 12, true)
  const directoryOffset = tail.getUint32(end + 16, true)
  if (directorySize === ZIP64_MARKER || directoryOffset === ZIP64_MARKER)
    throw new Error('the archive is too large to read')
  if (count > maxEntries)
    throw new Error(`the archive holds more than ${maxEntries.toLocaleString()} files`)
  if (directoryOffset + directorySize > tailStart + end) throw damaged()

  const directory = viewOf(
    await bytesOf(archive.slice(directoryOffset, directoryOffset + directorySize)),
  )
  const names = new TextDecoder()
  const entries: ZipEntry[] = []
  let at = 0
  for (let index = 0; index < count; index++) {
    if (at + CENTRAL_SIZE > directory.byteLength) throw damaged()
    if (directory.getUint32(at, true) !== CENTRAL_SIGNATURE) throw damaged()
    const nameLength = directory.getUint16(at + 28, true)
    const nameStart = at + CENTRAL_SIZE
    if (nameStart + nameLength > directory.byteLength) throw damaged()
    const header: EntryHeader = {
      flags: directory.getUint16(at + 8, true),
      method: directory.getUint16(at + 10, true),
      crc: directory.getUint32(at + 16, true),
      compressedSize: directory.getUint32(at + 20, true),
      size: directory.getUint32(at + 24, true),
      localOffset: directory.getUint32(at + 42, true),
    }
    entries.push({
      path: names.decode(
        new Uint8Array(directory.buffer, directory.byteOffset + nameStart, nameLength),
      ),
      size: header.size,
      read: () => readEntry(archive, header),
    })
    at =
      nameStart +
      nameLength +
      directory.getUint16(at + 30, true) +
      directory.getUint16(at + 32, true)
  }
  return entries
}
