import { spawnSync } from 'node:child_process'

for (const key of ['CAELESTIS_TEST_POSTGRES_URL', 'CAELESTIS_TEST_S3_ENDPOINT']) {
  if (!process.env[key]) throw new Error(`${key} must point to a disposable test service`)
}
const run = (name, args, env) => {
  const result = spawnSync('pnpm', ['--filter', `@caelestis/${name}`, ...args], {
    stdio: 'inherit',
    env,
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run('backend', ['test:integration'], { ...process.env, CAELESTIS_INTEGRATION_DATABASE: '1' })
run('storage', ['test:s3'], process.env)
