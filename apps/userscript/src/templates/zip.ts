import { crc32 } from '@caelestis/shared'

/**
 * Reading the ZIP archives that batch tools such as Ditherette export: stored or deflated entries,
 * UTF-8 names, no Zip64 and no encryption. Only the central directory is read up front; each entry
 * reads its own bytes from the archive when asked, so one damaged entry fails alone.
 *
 * `zipArchive` writes the same subset, which is what a backup is.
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

/** One file to write: `data` is its content, or absent for a directory, whose path ends in `/`. */
export interface ZipFile {
  readonly path: string
  readonly data?: Blob
}

const UTF8_FLAG = 0x0800
const VERSION_NEEDED = 20
const MAX_ENTRIES = 0xffff
const MAX_OFFSET = 0xfffffffe
const DOS_EPOCH = 1980

const deflate = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  bytesOf(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).blob(),
  )

/** The time and date fields of a ZIP header, in the local time an archiver shows. */
const dosTime = (at: Date): { time: number; date: number } => ({
  time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
  date: ((at.getFullYear() - DOS_EPOCH) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
})

/**
 * A ZIP archive of `files`, in order. Each file is deflated unless that would not make it smaller.
 * Throws past what an archive without Zip64 can address.
 */
export const zipArchive = async (files: readonly ZipFile[], at = new Date()): Promise<Blob> => {
  if (files.length > MAX_ENTRIES) throw new Error('too many files for one archive')
  const { time, date } = dosTime(at)
  const names = new TextEncoder()
  const parts: BlobPart[] = []
  const central: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  for (const file of files) {
    const name = names.encode(file.path)
    const bytes = file.data === undefined ? new Uint8Array(0) : await bytesOf(file.data)
    const packed = bytes.length === 0 ? bytes : await deflate(bytes)
    const method = packed.length < bytes.length ? DEFLATED : STORED
    const data = method === DEFLATED ? packed : bytes
    const crc = crc32(bytes)
    const header = (size: number, signature: number) => {
      const record = new Uint8Array(size + name.length)
      const view = viewOf(record)
      view.setUint32(0, signature, true)
      record.set(name, size)
      return { record, view }
    }

    const local = header(LOCAL_SIZE, LOCAL_SIGNATURE)
    local.view.setUint16(4, VERSION_NEEDED, true)
    local.view.setUint16(6, UTF8_FLAG, true)
    local.view.setUint16(8, method, true)
    local.view.setUint16(10, time, true)
    local.view.setUint16(12, date, true)
    local.view.setUint32(14, crc, true)
    local.view.setUint32(18, data.length, true)
    local.view.setUint32(22, bytes.length, true)
    local.view.setUint16(26, name.length, true)

    const entry = header(CENTRAL_SIZE, CENTRAL_SIGNATURE)
    entry.view.setUint16(4, VERSION_NEEDED, true)
    entry.view.setUint16(6, VERSION_NEEDED, true)
    entry.view.setUint16(8, UTF8_FLAG, true)
    entry.view.setUint16(10, method, true)
    entry.view.setUint16(12, time, true)
    entry.view.setUint16(14, date, true)
    entry.view.setUint32(16, crc, true)
    entry.view.setUint32(20, data.length, true)
    entry.view.setUint32(24, bytes.length, true)
    entry.view.setUint16(28, name.length, true)
    entry.view.setUint32(42, offset, true)

    parts.push(local.record, data)
    central.push(entry.record)
    offset += local.record.length + data.length
    if (offset > MAX_OFFSET) throw new Error('the archive is too large to write')
  }
  const directorySize = central.reduce((total, record) => total + record.length, 0)
  const end = new Uint8Array(END_SIZE)
  const trailer = viewOf(end)
  trailer.setUint32(0, END_SIGNATURE, true)
  trailer.setUint16(8, files.length, true)
  trailer.setUint16(10, files.length, true)
  trailer.setUint32(12, directorySize, true)
  trailer.setUint32(16, offset, true)
  return new Blob([...parts, ...central, end], { type: 'application/zip' })
}
