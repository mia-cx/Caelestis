// Stands in for `cloudflare:workers` in tests, which run outside workerd (vite.config.ts).
// Tests set the bindings and vars they need on `env`.

export const env: Record<string, unknown> = {}

export function waitUntil(promise: Promise<unknown>): void {
  void promise
}
