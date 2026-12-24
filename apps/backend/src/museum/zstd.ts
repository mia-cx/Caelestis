import { decompress } from 'fzstd'

const FRAME_MAGIC = 0xfd2fb528
const BLOCK_HEADER_BYTES = 3
const CHECKSUM_BYTES = 4

/**
 * Decompress the Zstandard frame at `offset`, and say where it ends. The frame must declare its
 * size, as every frame in the archive does, and one declaring more than `limit` bytes is refused
 * before anything is allocated for it.
 */
export const inflateFrame = (
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { readonly content: Uint8Array; readonly end: number } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (offset + 6 > bytes.length || view.getUint32(offset, true) !== FRAME_MAGIC)
    throw new Error('Invalid archive compression.')
  const descriptor = view.getUint8(offset + 4)
  const singleSegment = (descriptor & 0x20) !== 0
  // Dictionaries and reserved bits: the archive uses neither.
  if ((descriptor & 0x0b) !== 0) throw new Error('Unsupported archive compression header.')
  let end = offset + (singleSegment ? 5 : 6)
  const sizeBytes = descriptor >> 6 === 0 ? (singleSegment ? 1 : 0) : 1 << (descriptor >> 6)
  if (sizeBytes === 0 || sizeBytes === 8 || end + sizeBytes > bytes.length)
    throw new Error('Unsupported archive compression size.')
  let size = sizeBytes === 2 ? 256 : 0
  for (let i = 0; i < sizeBytes; i++) size += view.getUint8(end + i) * 256 ** i
  if (size > limit) throw new Error('Archive data exceeds its size limit.')
  end += sizeBytes
  for (let last = false; !last; ) {
    if (end + BLOCK_HEADER_BYTES > bytes.length) throw new Error('Truncated archive compression.')
    const header = view.getUint16(end, true) + view.getUint8(end + 2) * 65_536
    const repeatsOneByte = ((header >> 1) & 3) === 1
    end += BLOCK_HEADER_BYTES + (repeatsOneByte ? 1 : header >> 3)
    last = (header & 1) === 1
  }
  if ((descriptor & 4) !== 0) end += CHECKSUM_BYTES
  if (end > bytes.length) throw new Error('Truncated archive compression.')
  const content = decompress(bytes.subarray(offset, end))
  if (content.length !== size) throw new Error('Invalid archive compression length.')
  return { content, end }
}
