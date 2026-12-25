// Stands in for `cloudflare:workers` in tests, which run outside workerd (vite.config.ts).
// Tests set the vars they need on `env`.

import type { env as workerEnv } from 'cloudflare:workers'

export const env: typeof workerEnv = {}

export function waitUntil(promise: Promise<unknown>): void {
  void promise
}
