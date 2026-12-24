import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { findRetry, RUN_TITLE, SAFARI_JOB } from './retry-safari-upload.mjs'

const finishRelease = readFileSync(
  new URL('../workflows/finish-release.yml', import.meta.url),
  'utf8',
)

// GitHub's answers for run 51673232678, whose Safari job no runner took, and for a job another run
// replaced in its concurrency group while it waited (job 159622881444). The run title is the one
// finish-release.yml sets since.
const created = '2026-12-24T21:50:52Z'
const noRunner = 'The job was not acquired by Runner of type hosted even after multiple attempts'
const replaced = 'Canceling since a higher priority waiting request for safari-release exists'
const unclaimed = { conclusion: 'cancelled', steps: [], annotation: noRunner }

const hoursLater = (hours) => Date.parse(created) + hours * 60 * 60 * 1000

/** A finished run of Finish release. `safari` is its Safari job, whose id is ten times the run's. */
const finished = (id, build, safari, run = {}) => ({
  run: {
    id,
    display_title: `Finish release for App release #${build}`,
    status: 'completed',
    conclusion: ['success', 'skipped'].includes(safari.conclusion) ? 'success' : 'failure',
    created_at: created,
    html_url: `https://github.com/mia-cx/Caelestis/actions/runs/${id}`,
    ...run,
  },
  safari: { id: id * 10, name: SAFARI_JOB, steps: [{ name: 'Set up job' }], ...safari },
})

/** Serves those runs the way GitHub's API does, and fails on any other request. */
const github = (releases) => (path) => {
  if (path.startsWith('actions/workflows/finish-release.yml/runs?')) {
    return { workflow_runs: releases.map(({ run }) => run) }
  }
  for (const { run, safari } of releases) {
    if (path === `actions/runs/${run.id}/jobs`) {
      const handoff = { id: 1, name: 'Read what App release handed off', conclusion: 'success' }
      return { jobs: [handoff, safari] }
    }
    if (path === `check-runs/${safari.id}/annotations`) return [{ message: safari.annotation }]
  }
  throw new Error(`Unexpected request: ${path}`)
}

describe('Safari upload retry', () => {
  for (const [behaviour, releases, job, hours = 1] of [
    ['re-runs an upload no runner took', [finished(5, 900, unclaimed)], 50],
    [
      'looks past later pushes that upload nothing',
      [finished(6, 901, { conclusion: 'skipped' }), finished(5, 900, unclaimed)],
      50,
    ],
    ['keeps retrying for a day', [finished(5, 900, unclaimed)], 50, 23.9],
    ['stops after a day', [finished(5, 900, unclaimed)], undefined, 24],
    [
      'leaves a failed build, signing or upload',
      [
        finished(5, 900, {
          conclusion: 'failure',
          annotation: 'Process completed with exit code 1.',
        }),
      ],
    ],
    [
      'leaves an upload cancelled while it ran',
      [finished(5, 900, { conclusion: 'cancelled', annotation: 'The operation was canceled.' })],
    ],
    [
      'leaves an upload cancelled while it waited for a runner',
      [finished(5, 900, { ...unclaimed, annotation: replaced })],
    ],
    [
      'leaves an older release once a newer one uploaded',
      [finished(6, 901, { conclusion: 'success' }), finished(5, 900, unclaimed)],
    ],
    [
      'leaves an older release re-run after a newer one uploaded',
      [finished(7, 900, unclaimed), finished(6, 901, { conclusion: 'success' })],
    ],
    [
      'retries only the newest of two uploads no runner took',
      [finished(6, 901, unclaimed), finished(5, 900, unclaimed)],
      60,
    ],
    [
      'waits while another run, such as a manual retry, is going',
      [
        finished(5, 900, unclaimed),
        finished(4, 899, unclaimed, { status: 'in_progress', conclusion: null }),
      ],
    ],
    [
      'leaves runs from before titles carried a build number',
      [finished(5, 900, unclaimed, { display_title: 'Finish release' })],
    ],
  ]) {
    it(behaviour, () => {
      assert.equal(findRetry(github(releases), hoursLater(hours)).job, job)
    })
  }

  it('finds the upload by the names Finish release gives its runs and jobs', () => {
    assert.ok(
      finishRelease.includes(
        `\nrun-name: '${RUN_TITLE}\${{ github.event.workflow_run.run_number }}'\n`,
      ),
    )
    assert.ok(finishRelease.includes(`\n    name: ${SAFARI_JOB}\n`))
  })

  it('deploys on a retry only the sites no earlier attempt deployed', (t) => {
    const script = finishRelease.match(
      / {6}- name: Skip sites an earlier attempt deployed\n[\s\S]*? {8}run: \|\n([\s\S]*?)\n\n/,
    )?.[1]
    assert.ok(script)
    for (const site of ['docs', 'product site']) {
      assert.ok(finishRelease.includes(`\n    name: Deploy ${site}\n`))
    }
    const directory = mkdtempSync(join(tmpdir(), 'caelestis-sites-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    writeFileSync(join(directory, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$SUCCEEDED"\n', {
      mode: 0o755,
    })
    const skipped = (...succeeded) => {
      const output = join(directory, 'output')
      writeFileSync(output, '')
      const { status, stderr } = spawnSync('/bin/bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          SUCCEEDED: succeeded.join('\n'),
          GITHUB_OUTPUT: output,
        },
      })
      assert.equal(status, 0, stderr)
      return readFileSync(output, 'utf8')
    }
    const sites = 'Skip sites a newer release ships'
    const docs = 'Deploy docs / Check and deploy'
    const web = 'Deploy product site / Check and deploy'
    assert.equal(skipped(sites, docs, web), 'docs=false\nweb=false\n')
    assert.equal(skipped(sites, web), 'web=false\n')
    assert.equal(skipped(sites), '')
  })
})
