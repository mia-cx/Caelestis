import { expect, it } from 'vitest'
import { normalizeMetricClientIdentity } from '../src/metrics/request-metrics.js'

it('keeps any semver version a client reports, whichever release the backend came from', () => {
  for (const version of ['1.17.0', '0.1.0', '2.0.0-beta.1', '1.2.3+build.5']) {
    expect(normalizeMetricClientIdentity('userscript', version)).toEqual({
      client: 'userscript',
      clientVersion: version,
    })
  }
  expect(normalizeMetricClientIdentity('frontend', '1.4.2').clientVersion).toBe('1.4.2')
})

it('labels versions outside semver and unknown clients as unknown', () => {
  for (const version of [
    'development',
    'abc123def456',
    '1.2',
    '01.2.3',
    'v1.2.3',
    '1.2.3 ',
    '',
    `1.2.3-${'a'.repeat(27)}`,
  ]) {
    expect(normalizeMetricClientIdentity('userscript', version).clientVersion).toBe('unknown')
  }
  expect(normalizeMetricClientIdentity('bot', '1.0.0').client).toBe('unknown')
})
