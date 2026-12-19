// Stands in for `cloudflare:workers` in tests, which run outside workerd (vite.config.ts).
// Tests set the vars they need on `env`.

export const env: { ROBOTS?: string } = {}

export function waitUntil(promise: Promise<unknown>): void {
  void promise
}
