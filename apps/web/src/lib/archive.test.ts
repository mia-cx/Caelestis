import { describe, expect, it } from 'vitest'
import {
  archiveHost,
  buildArchivePlayerUrl,
  DEFAULT_ARCHIVE_VIEW,
  PRODUCTION_ARCHIVE_URL,
  resolveArchiveUrl,
  STAGING_ARCHIVE_URL,
} from './archive.js'

describe('resolveArchiveUrl', () => {
  it('defaults to production with no dependency on staging', () => {
    expect(resolveArchiveUrl({})).toBe(PRODUCTION_ARCHIVE_URL)
    expect(resolveArchiveUrl({ siteUrl: 'https://caelest.is' })).toBe(PRODUCTION_ARCHIVE_URL)
  })

  it('targets staging when building for staging.caelest.is or CLOUDFLARE_ENV=staging', () => {
    expect(resolveArchiveUrl({ siteUrl: 'https://staging.caelest.is' })).toBe(STAGING_ARCHIVE_URL)
    expect(resolveArchiveUrl({ cloudflareEnv: 'staging' })).toBe(STAGING_ARCHIVE_URL)
  })

  it('honours an explicit override and normalises the trailing slash', () => {
    expect(resolveArchiveUrl({ archiveUrl: 'https://staging.archive.caelest.is' })).toBe(
      STAGING_ARCHIVE_URL,
    )
    expect(resolveArchiveUrl({ archiveUrl: 'http://localhost:5174' })).toBe(
      'http://localhost:5174/',
    )
  })
})

describe('buildArchivePlayerUrl', () => {
  it('builds a player permalink compatible with v0.1.0 and staging', () => {
    expect(buildArchivePlayerUrl(PRODUCTION_ARCHIVE_URL, DEFAULT_ARCHIVE_VIEW)).toBe(
      'https://archive.caelest.is/?lat=35.0116&lng=135.7681&zoom=12&t=2025-08-28T22:00Z&speed=7d',
    )
    expect(
      buildArchivePlayerUrl('https://staging.archive.caelest.is', {
        lat: 48.8566,
        lng: 2.3522,
        zoom: 13,
      }),
    ).toBe('https://staging.archive.caelest.is/?lat=48.8566&lng=2.3522&zoom=13')
  })
})

describe('archiveHost', () => {
  it('extracts the display hostname from production and staging origins', () => {
    expect(archiveHost(PRODUCTION_ARCHIVE_URL)).toBe('archive.caelest.is')
    expect(archiveHost(STAGING_ARCHIVE_URL)).toBe('staging.archive.caelest.is')
  })
})
