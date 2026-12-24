import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * Re-runs the newest release's Safari upload when GitHub had no macOS runner for it.
 *
 *   retry-safari-upload.mjs <owner/repo>
 *
 * retry-safari-upload.yml runs this on a schedule. It keeps no state: each check reads what Finish
 * release's runs say now.
 */

/** Job and run names in finish-release.yml. A release's build number is App release's run number. */
export const SAFARI_JOB = 'Upload Safari apps to App Store Connect'
export const RUN_TITLE = 'Finish release for App release #'

/** GitHub's annotation on a job no runner took. A cancelled job carries a different one. */
const NO_RUNNER = 'The job was not acquired by Runner of type hosted'

/** Retries stop a day after the release. At two an hour, that stays under GitHub's 50 re-runs. */
const RETRY_FOR_MS = 24 * 60 * 60 * 1000

/** Runs from before the title carried a build number have none, and are never retried. */
const buildOf = (run) =>
  run.display_title.startsWith(RUN_TITLE) ? Number(run.display_title.slice(RUN_TITLE.length)) : 0

/**
 * Decides which job to re-run, if any, and says why. `get` reads a path of the repository's API.
 *
 * Only the newest release that reached its Safari upload counts, whatever became of that upload: it
 * carries everything an older one would.
 */
export const findRetry = (get, now) => {
  const { workflow_runs: runs } = get('actions/workflows/finish-release.yml/runs?per_page=100')
  if (runs.some((run) => run.status !== 'completed')) {
    return { reason: 'Finish release is running, so this waits for the next check.' }
  }
  const retryable = (run) =>
    run.conclusion !== 'success' && now - Date.parse(run.created_at) < RETRY_FOR_MS
  if (!runs.some(retryable)) return { reason: 'No release failed to finish in the past day.' }

  const newestFirst = runs
    .filter((run) => buildOf(run) > 0)
    .sort((a, b) => buildOf(b) - buildOf(a) || b.id - a.id)
  for (const run of newestFirst) {
    const job = get(`actions/runs/${run.id}/jobs`).jobs.find(({ name }) => name === SAFARI_JOB)
    if (!job || job.conclusion === 'skipped') continue

    const upload = `Build ${buildOf(run)}'s Safari upload (${run.html_url})`
    if (job.conclusion === 'success') return { reason: `${upload} succeeded.` }
    if (!retryable(run)) return { reason: `${upload} is over a day old, so retries have stopped.` }
    const neverStarted =
      job.steps.length === 0 &&
      get(`check-runs/${job.id}/annotations`).some(({ message }) => message.startsWith(NO_RUNNER))
    if (!neverStarted) return { reason: `${upload} failed or was cancelled, so it needs a person.` }
    return { job: job.id, reason: `${upload} found no runner, so it runs again.` }
  }
  return { reason: 'No recent release uploads Safari.' }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [repository] = process.argv.slice(2)
  if (!repository) throw new Error('Usage: retry-safari-upload.mjs <owner/repo>')
  // A hundred runs come to over 1 MB, Node's default limit.
  const maxBuffer = 32 * 1024 * 1024
  const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer })
  const get = (path) => JSON.parse(gh(`repos/${repository}/${path}`))
  const { job, reason } = findRetry(get, Date.now())
  console.log(reason)
  if (job) gh('--method', 'POST', `repos/${repository}/actions/jobs/${job}/rerun`)
}
