import { vi } from 'vitest'

let jumps = 0

/**
 * Move past the few minutes the server keeps images and masks in memory. Tests in a file share that
 * memory, so each jump lands past the last one's too. The test must restore its mocks afterwards.
 */
export const forgetMemory = () => {
  const later = Date.now() + ++jumps * 10 * 60_000
  vi.spyOn(Date, 'now').mockImplementation(() => later)
}
