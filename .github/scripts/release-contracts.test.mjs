import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertNoMixedPackageKinds,
  validatePendingUserscriptChangeset,
  validateUserscriptChangeset,
} from './check-userscript-release-notes.mjs'
import { postReleaseAnnouncement, releaseAnnouncementPayloads } from './post-release.mjs'
import { prepareAppRelease } from './prepare-app-release.mjs'
import { portableImages, portableVersion } from './prepare-portable-release.mjs'
import { prepareUserscriptRelease } from './prepare-userscript-release.mjs'
import { releaseBody, shippedIssues } from './release-issues.mjs'
import { isReleaseMerge, releaseValidated } from './release-merge.mjs'
import { fitReleaseNotes, releaseNotesFor } from './release-notes.mjs'

const notes = '### Patch Changes\n\n- abc1234: Preserve template placement.'
const changelog = `# Changes\n\n## 1.2.3\n\n${notes}\n\n## 1.2.2\n\nOlder change.\n`
const changeset = '---\n"@caelestis/userscript": patch\n---\n\nPreserve template placement.\n'

test('release credentials cross both reusable workflow boundaries and portable publishing keeps its own gate', () => {
  const workflow = (name) =>
    readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), 'utf8')
  const job = (source, name) =>
    source.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:|$)`))?.[1] ?? ''
  const outer = job(workflow('app-release'), 'portable')
  const release = workflow('portable-release')
  assert.match(outer, /uses: .*portable-release\.yml/)
  assert.match(outer, /secrets: inherit/)
  assert.match(job(release, 'publish'), /needs: validate/)
  // A release without reusable PR proof runs live acceptance itself; publication never waits on it.
  assert.match(job(release, 'cloudflare'), /if: \$\{\{ !inputs.checks_validated \}\}/)
  assert.match(job(release, 'cloudflare'), /secrets: inherit/)
  assert.doesNotMatch(job(release, 'publish'), /needs:.*cloudflare/)
  const cloudflare = job(workflow('portable-ci'), 'cloudflare')
  assert.match(cloudflare, /uses: .*portable-cloudflare\.yml/)
  assert.match(cloudflare, /secrets: inherit/)
  assert.match(
    cloudflare,
    /if: github.event_name == 'pull_request' && github.head_ref == 'changeset-release\/main'/,
  )
})

test('validated releases skip only pure checks and retain deployment and portable artifact producers', () => {
  const workflow = (name) =>
    readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), 'utf8')
  const job = (source, name) =>
    source.match(new RegExp(`\n  ${name}:\n([\\s\\S]*?)(?=\n  [\\w-]+:|$)`))?.[1] ?? ''
  const step = (source, name) =>
    source.match(new RegExp(`- name: ${name}\n([\\s\\S]*?)(?=\n      - |$)`))?.[1] ?? ''
  const app = workflow('app-release')
  const version = job(app, 'version')
  assert.match(version, /actions: read/)
  assert.match(version, /validated: \$\{\{ steps.validate.outputs.validated \}\}/)
  assert.match(
    step(version, 'Check whether the release PR already passed checks'),
    /if: github.event_name == 'push' && github.ref == 'refs\/heads\/main' && steps.release.outputs.release == 'true'/,
  )
  for (const name of ['backend', 'frontend', 'portable']) {
    assert.match(
      job(app, name),
      /checks_validated: \$\{\{ needs.version.outputs.validated == 'true' \}\}/,
    )
    assert.doesNotMatch(job(app, name).split('uses:')[0], /validated/)
  }
  // Finish release receives the same proof through App release's handoff.
  assert.match(
    step(job(app, 'handoff'), 'Record what Finish release ships'),
    /CHECKS_VALIDATED: \$\{\{ needs.version.outputs.validated == 'true' \}\}/,
  )
  for (const name of ['docs', 'web']) {
    assert.match(
      job(workflow('finish-release'), name),
      /checks_validated: \$\{\{ needs.release.outputs.checks_validated == 'true' \}\}/,
    )
  }
  const userscript = job(app, 'userscript')
  for (const name of ['Typecheck', 'Test']) {
    assert.match(
      step(userscript, `${name} userscript and dependencies`),
      /if: needs.version.outputs.validated != 'true'/,
    )
    assert.doesNotMatch(
      step(workflow('userscript-ci'), `${name} userscript and dependencies`),
      /if:/,
    )
  }
  for (const name of [
    'Build userscript and dependencies',
    'Prepare userscript release',
    'Package the extension and its source',
  ]) {
    assert.doesNotMatch(step(userscript, name), /if:/)
    assert.match(step(userscript, name), /run:/)
  }
  const deploy = workflow('deploy')
  assert.match(step(deploy, 'Check code'), /if: '!inputs.checks_validated'/)
  // Each deploy builds and checks only its own app and the workspace packages it uses.
  const scope = /--filter="@caelestis\/\$APP\.\.\."/
  assert.match(step(deploy, 'Build the app and its dependencies'), scope)
  assert.match(step(deploy, 'Check code'), scope)
  assert.match(deploy, /APP: \$\{\{ inputs.app \}\}/)
  const backendOnly = [
    'Check D1 access',
    'Apply backend database migrations',
    'Ensure share image queue',
    'Deploy backend',
  ]
  for (const name of [...backendOnly, 'Build the app and its dependencies', 'Deploy the app']) {
    assert.match(step(deploy, name), /run:/)
    assert.doesNotMatch(step(deploy, name), /validated/)
  }
  assert.doesNotMatch(step(deploy, 'Build the app and its dependencies'), /if:/)
  for (const name of backendOnly) {
    assert.match(step(deploy, name), /if: inputs.app == 'backend'\n/)
  }
  assert.match(step(deploy, 'Deploy the app'), /if: inputs.app != 'backend'\n/)
  assert.match(step(deploy, 'Deploy the app'), /run: pnpm --dir "apps\/\$APP" exec wrangler deploy/)
  const portable = workflow('portable-ci')
  const release = workflow('portable-release')
  assert.match(job(release, 'validate'), /checks_validated: \$\{\{ inputs.checks_validated \}\}/)
  assert.doesNotMatch(job(release, 'validate'), /if:/)
  assert.match(job(release, 'publish'), /needs: validate/)
  assert.match(job(release, 'publish'), /pattern: portable-images-\*/)
  for (const name of ['deploy', 'portable-release', 'portable-ci']) {
    assert.match(workflow(name), /checks_validated:\n[\s\S]*?type: boolean\n {8}default: false/)
  }
  for (const name of ['release-tooling', 'runtime', 'chart', 'compose', 'helm']) {
    assert.match(job(portable, name), /if: .* && !inputs.checks_validated/)
  }
  // Published images are rebuilt after merge, so they are always scanned.
  for (const name of ['image', 'scan']) {
    assert.match(job(portable, name), /if: needs.changes.outputs.stacks == 'true'\n/)
  }
  assert.match(job(portable, 'image'), /name: portable-images-\$\{\{ matrix.arch \}\}/)
  const releasePr =
    /if: github.event_name == 'pull_request' && github.head_ref == 'changeset-release\/main'/
  const releaseCheckJob = job(portable, 'release-checks')
  assert.match(releaseCheckJob, releasePr)
  const releaseChecks = step(releaseCheckJob, 'Check release code')
  for (const command of ['lint', 'check', 'test']) {
    assert.ok(releaseChecks.includes(`pnpm ${command}`))
  }
  assert.ok(step(deploy, 'Check code').includes('pnpm lint'))
  assert.ok(step(deploy, 'Check code').includes('turbo run check test'))
  const userscriptCi = job(workflow('userscript-ci'), 'build')
  assert.match(step(userscriptCi, 'Upload the tested release tree'), releasePr)
  for (const source of [releaseCheckJob, userscriptCi]) {
    assert.match(step(source, 'Record the tested release tree'), /git rev-parse 'HEAD\^\{tree\}'/)
    const evidence = step(source, 'Upload the tested release tree')
    assert.match(evidence, /name: release-check-tree/)
    assert.match(evidence, /path: \$\{\{ runner.temp \}\}\/release-check-tree.txt/)
    assert.match(evidence, /if-no-files-found: error/)
  }
})

test('a release ships its apps in order, skips unchanged apps, and only a failed backend holds back another', () => {
  const workflow = (name) =>
    readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), 'utf8')
  const job = (source, name) =>
    source.match(new RegExp(`\n  ${name}:\n([\\s\\S]*?)(?=\n  [\\w-]+:|$)`))?.[1] ?? ''
  const step = (source, name) =>
    source.match(new RegExp(`- name: ${name}\n([\\s\\S]*?)(?=\n      - |$)`))?.[1] ?? ''
  const needs = (source) => source.match(/\n {4}needs: (.*)/)?.[1]
  const condition = (source) => source.match(/\n {4}if: >-\n([\s\S]*?)\n {4}\w/)?.[1] ?? ''
  const app = workflow('app-release')
  const finish = workflow('finish-release')

  // 1. Userscript and extension stores: the userscript skips unless this merge bumped its version.
  assert.match(
    condition(job(app, 'userscript')),
    /needs.version.outputs.release == 'true' &&\n\s*needs.version.outputs.userscript_released == 'true'\) \|\|\n\s*inputs.retry_userscript_announcement$/,
  )
  assert.match(
    job(app, 'version'),
    /userscript_released: \$\{\{ steps.released.outputs.userscript \}\}/,
  )
  assert.match(
    condition(job(app, 'extension-stores')),
    /needs.userscript.outputs.verified == 'true' \|\| inputs.retry_extension_submission/,
  )
  assert.equal(needs(job(app, 'extension-stores')), '[version, userscript]')

  // 2. Backend, after the stores, whether or not they ran or failed.
  const backend = job(app, 'backend')
  assert.equal(needs(backend), '[version, userscript, extension-stores]')
  assert.match(condition(backend), /^\s*!cancelled\(\) && needs.version.result == 'success' &&/)
  assert.match(condition(backend), /needs.version.outputs.target_backend_released == 'true'$/)
  assert.match(backend, /app: backend\n/)

  // 3. Frontend, after the backend, unless the backend deploy ran and failed.
  const frontend = job(app, 'frontend')
  assert.equal(needs(frontend), '[version, userscript, extension-stores, backend]')
  assert.match(condition(frontend), /^\s*!cancelled\(\) && needs.version.result == 'success' &&/)
  assert.match(condition(frontend), /target_frontend_released == 'true' &&/)
  assert.match(condition(frontend), /needs.backend.result != 'failure'$/)
  assert.match(frontend, /app: frontend\n/)
  for (const source of [backend, frontend]) {
    assert.match(source, /uses: \.\/\.github\/workflows\/deploy\.yml/)
    assert.match(source, /release_sha: \$\{\{ needs.version.outputs.target_release_sha \}\}/)
    assert.match(source, /secrets: inherit/)
  }
  // The frontend's build serves under /frontend; no other app sets a base path.
  assert.match(
    workflow('deploy'),
    /CAELESTIS_BASE_PATH: \$\{\{ inputs.app == 'frontend' && '\/frontend' \|\| '' \}\}/,
  )

  // Tags and announcements follow the app that actually deployed, with the version and notes of the
  // deployed commit, even when a retry deploys an older commit than the one it runs from.
  const tags = job(app, 'deployed-apps')
  assert.equal(needs(tags), '[version, backend, frontend]')
  assert.doesNotMatch(app, /needs\.deploy\b/)
  assert.doesNotMatch(tags, /changesets/)
  assert.match(
    step(tags, 'Check out repository'),
    /ref: \$\{\{ needs.version.outputs.target_release_sha \}\}/,
  )
  assert.match(
    step(tags, 'Prepare frontend version'),
    /if: needs.frontend.result == 'success' \|\| inputs.retry_frontend_announcement\n/,
  )
  assert.match(step(tags, 'Prepare backend version'), /if: needs.backend.result == 'success'\n/)
  assert.match(step(tags, 'Create frontend version tag'), /needs.frontend.result == 'success'/)
  for (const name of [
    'Create backend version tag',
    'Check whether this backend tag already exists',
  ]) {
    assert.match(step(tags, name), /steps.backend.outcome == 'success'/)
  }
  for (const name of [
    'Create frontend version tag',
    'Check whether this frontend tag already exists',
    'Announce frontend release in Discord',
  ]) {
    assert.match(step(tags, name), /steps.frontend.outcome == 'success'/)
  }

  // Docs and product site carry no version: they ship when they or a workspace dependency changed
  // since the previous release merge, the last commit before this one to write an app changelog.
  const sites = step(job(app, 'version'), 'Find sites changed since the previous release')
  assert.match(
    sites,
    /if: steps.release.outputs.release == 'true' \|\| inputs.retry_release_commit != ''/,
  )
  assert.match(
    sites,
    /git log -1 --first-parent --format=%H "\$RELEASE_SHA\^" -- apps\/userscript\/CHANGELOG.md apps\/frontend\/CHANGELOG.md apps\/backend\/CHANGELOG.md/,
  )
  assert.match(
    sites,
    /turbo query affected --packages @caelestis\/docs @caelestis\/web --base "\$previous" --head "\$RELEASE_SHA"/,
  )

  // App release hands Finish release the release commit, the proof, and what is left to ship.
  const handoff = job(app, 'handoff')
  assert.equal(needs(handoff), '[version, extension-stores]')
  assert.match(condition(handoff), /^\s*!cancelled\(\) && needs.version.result == 'success' &&/)
  const submitted =
    /contains\(fromJSON\('\["success", "failure"\]'\), needs.extension-stores.result\)/
  assert.match(condition(handoff), submitted)
  const record = step(handoff, 'Record what Finish release ships')
  assert.match(record, /RELEASE_SHA: \$\{\{ needs.version.outputs.target_release_sha \}\}/)
  assert.match(record, new RegExp(`EXTENSION_SUBMITTED: \\$\\{\\{ ${submitted.source} \\}\\}`))
  assert.match(record, /DOCS: \$\{\{ needs.version.outputs.docs_changed == 'true' \}\}/)
  assert.match(record, /WEB: \$\{\{ needs.version.outputs.web_changed == 'true' \}\}/)
  // One handoff per attempt, so a re-run that hands off nothing replays nothing.
  assert.match(
    step(handoff, 'Upload the handoff'),
    /name: release-\$\{\{ github.run_attempt \}\}\n/,
  )

  // 4. Safari, in its own workflow so its failure never fails App release. Only a same-repo push or
  // manual App release run counts, and only uploads share the Safari queue.
  assert.match(finish, /workflow_run:\n {4}workflows: \[App release\]\n {4}types: \[completed\]/)
  const read = job(finish, 'release')
  assert.match(read, /github.event.workflow_run.head_repository.full_name == github.repository/)
  assert.match(
    read,
    /contains\(fromJSON\('\["push", "workflow_dispatch"\]'\), github.event.workflow_run.event\)/,
  )
  assert.match(read, /actions: read/)
  const download = step(read, 'Download the handoff')
  assert.match(download, /NAME: release-\$\{\{ github.event.workflow_run.run_attempt \}\}\n/)
  assert.match(download, /artifacts\?name=\$NAME"/)
  assert.match(download, /gh run download "\$RUN_ID" .*--name "\$NAME"/)
  assert.match(download, /test\("\^\[0-9a-f\]\{40\}\$"\)/)
  assert.doesNotMatch(finish, /^concurrency:/m)
  const safari = job(finish, 'safari')
  assert.equal(needs(safari), 'release')
  assert.match(safari, /if: needs.release.outputs.extension_submitted == 'true'\n/)
  assert.match(safari, /concurrency:\n {6}group: safari-release\n {6}cancel-in-progress: false/)

  // 5. Docs and product site last, even when Safari fails or is skipped. A release that Safari held
  // up past a newer release leaves the sites that newer release changed to it, judged after Safari.
  const fresh = job(finish, 'sites')
  assert.equal(needs(fresh), '[release, safari]')
  assert.match(condition(fresh), /^\s*!cancelled\(\) &&/)
  assert.match(
    step(fresh, 'Find a newer release'),
    /git log -1 --first-parent --format=%H "\$RELEASE_SHA..origin\/main" -- apps\/userscript\/CHANGELOG.md apps\/frontend\/CHANGELOG.md apps\/backend\/CHANGELOG.md/,
  )
  const newer = step(fresh, 'Skip sites the newer release changed')
  assert.match(newer, /if: steps.newest.outputs.sha != ''\n/)
  assert.match(
    newer,
    /turbo query affected --packages @caelestis\/docs @caelestis\/web --base "\$RELEASE_SHA" --head "\$NEWEST"/,
  )
  assert.match(newer, /echo "\$app=false"/)
  for (const name of ['docs', 'web']) {
    assert.match(
      fresh,
      new RegExp(
        `${name}: \\$\\{\\{ steps.deployed.outputs.${name} \\|\\| steps.newer.outputs.${name} \\|\\| needs.release.outputs.${name} \\}\\}`,
      ),
    )
    const site = job(finish, name)
    assert.equal(needs(site), '[release, sites]')
    assert.match(
      condition(site),
      new RegExp(`^\\s*!cancelled\\(\\) && needs.sites.outputs.${name} == 'true'$`),
    )
    assert.match(site, new RegExp(`app: ${name}\n`))
    assert.match(site, /release_sha: \$\{\{ needs.release.outputs.release_sha \}\}/)
    assert.match(site, /secrets: inherit/)
  }
})

test('only the product site waits for a working Museum embed before deployment', (t) => {
  const deploy = readFileSync(new URL('../workflows/deploy.yml', import.meta.url), 'utf8')
  const beforeDeploy = deploy.split('- name: Deploy the app')[0]
  const guard = beforeDeploy.match(
    /- name: Check the Museum player\n +if: inputs.app == 'web'\n +run: \|\n([\s\S]*?)(?=\n\n|$)/,
  )?.[1]
  assert.ok(guard, 'the web deploy must check its player before publishing')
  const directory = mkdtempSync(join(tmpdir(), 'caelestis-embed-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(
    join(directory, 'curl'),
    '#!/bin/sh\nprintf "%s\\n" "$@" > "$REQUEST"\necho "$RESPONSE"\n',
    {
      mode: 0o755,
    },
  )
  const request = join(directory, 'request')
  const run = (response) =>
    spawnSync('/bin/bash', ['-e', '-c', guard], {
      env: { PATH: directory, RESPONSE: response, REQUEST: request },
    }).status
  assert.equal(run('404 text/html'), 1)
  assert.equal(run('200 application/json'), 1)
  assert.equal(run('200 text/html; charset=utf-8'), 0)
  const urls = readFileSync(request, 'utf8')
    .split('\n')
    .filter((arg) => arg.startsWith('https://'))
  assert.deepEqual(urls, ['https://wplace.museum/embed'])
})

test('a backend-only release selects only the backend', (t) => {
  const app = readFileSync(new URL('../workflows/app-release.yml', import.meta.url), 'utf8')
  const released = app
    .match(
      /- name: Find apps changed by the merged release\n[\s\S]*?run: \|\n([\s\S]*?)(?=\n\n)/,
    )[1]
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n')
  const directory = mkdtempSync(join(tmpdir(), 'caelestis-released-apps-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'ignore' })
  const bump = (name, version) => {
    mkdirSync(join(directory, 'apps', name), { recursive: true })
    writeFileSync(join(directory, 'apps', name, 'package.json'), JSON.stringify({ version }))
  }
  git('init', '-b', 'main')
  for (const name of ['userscript', 'frontend', 'backend']) bump(name, '1.0.0')
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'base',
  )
  bump('backend', '1.1.0')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-am',
    'release',
  )
  const output = join(directory, 'output')
  const result = spawnSync('bash', ['-e', '-c', released], {
    cwd: directory,
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_SHA: 'HEAD' },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'userscript=false\nfrontend=false\nbackend=true\n')
})

test('portable release gates require every proof on the release PR and only images after it', () => {
  const portable = readFileSync(new URL('../workflows/portable-ci.yml', import.meta.url), 'utf8')
  const gate = portable.match(/node --input-type=module -e '([\s\S]*?)'/)[1]
  const results = Object.fromEntries(
    [
      'changes',
      'release-tooling',
      'release-checks',
      'runtime',
      'chart',
      'image',
      'compose',
      'helm',
      'scan',
      'cloudflare',
    ].map((name) => [name, { result: 'success' }]),
  )
  results.changes.outputs = { server: 'true', stacks: 'true', tooling: 'true' }
  const run = ({ reused = false, releasePr = false } = {}) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', gate], {
      env: {
        ...process.env,
        RESULTS: JSON.stringify(results),
        CHECKS_VALIDATED: String(reused),
        RELEASE_PR: String(releasePr),
      },
      encoding: 'utf8',
    })
  assert.equal(run({ releasePr: true }).status, 0)
  for (const name of ['cloudflare', 'release-checks']) {
    for (const result of ['skipped', 'failure', 'cancelled']) {
      results[name].result = result
      assert.notEqual(run({ releasePr: true }).status, 0, `${name}: ${result} passes no release PR`)
    }
    results[name].result = 'success'
  }
  results.cloudflare.result = 'skipped'
  results['release-checks'].result = 'skipped'
  assert.equal(run().status, 0)
  const proofs = ['release-tooling', 'runtime', 'chart', 'compose', 'helm']
  for (const name of proofs) results[name].result = 'skipped'
  assert.equal(run({ reused: true }).status, 0)
  assert.notEqual(run().status, 0)
  for (const name of ['image', 'scan']) {
    for (const result of ['skipped', 'failure', 'cancelled']) {
      results[name].result = result
      assert.notEqual(
        run({ reused: true }).status,
        0,
        `${name}: ${result} cannot authorize publication`,
      )
    }
    results[name].result = 'success'
  }
})

test('every release PR enables all portable checks regardless of its changed files', (t) => {
  const portable = readFileSync(new URL('../workflows/portable-ci.yml', import.meta.url), 'utf8')
  const detect = portable
    .match(/name: Detect server changes[\s\S]*?run: \|\n([\s\S]*?)(?=\n {2}release-tooling:)/)[1]
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n')
  const directory = mkdtempSync(join(tmpdir(), 'caelestis-release-gates-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, 'output')
  const result = spawnSync('bash', ['-e', '-c', detect], {
    cwd: directory,
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      EVENT: 'pull_request',
      HEAD_REF: 'changeset-release/main',
      RELEASE_SHA: '',
    },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'server=true\nstacks=true\ntooling=true\n')
})

test('release artifacts contain the built bytes, their digest, and only the selected release notes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'caelestis-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const app of ['userscript', 'backend', 'frontend', 'museum']) {
    mkdirSync(join(root, 'apps', app, 'dist'), { recursive: true })
    writeFileSync(join(root, 'apps', app, 'package.json'), JSON.stringify({ version: '1.2.3' }))
    writeFileSync(join(root, 'apps', app, 'CHANGELOG.md'), changelog)
  }
  const built = Buffer.from(
    '// ==UserScript==\n// @version      1.2.3\n// ==/UserScript==\nvoid 0;\n',
  )
  const builtPath = join(root, 'apps/userscript/dist/wplace-template-server.user.js')
  writeFileSync(builtPath, built)
  const release = prepareUserscriptRelease({ root, outputDirectory: join(root, 'output') })
  assert.deepEqual(readFileSync(release.stablePath), built)
  assert.deepEqual(readFileSync(release.versionedPath), built)
  const digest = createHash('sha256').update(built).digest('hex')
  assert.equal(release.sha256, digest)
  assert.equal(
    readFileSync(release.checksumPath, 'utf8'),
    `${digest}  caelestis.user.js\n${digest}  caelestis-v1.2.3.user.js\n`,
  )
  assert.equal(readFileSync(release.notesPath, 'utf8'), `${notes}\n`)
  for (const app of ['backend', 'frontend', 'timelapse']) {
    const appRelease = prepareAppRelease({ root, app, outputDirectory: join(root, app) })
    assert.equal(appRelease.tag, `${app}-v1.2.3`)
    assert.equal(readFileSync(appRelease.notesPath, 'utf8'), `${notes}\n`)
  }
  writeFileSync(builtPath, '// @version      1.2.2\n')
  assert.throws(
    () => prepareUserscriptRelease({ root, outputDirectory: join(root, 'bad') }),
    /version/,
  )
  assert.throws(
    () => prepareAppRelease({ root, app: '../userscript', outputDirectory: root }),
    /unsupported/,
  )
})

test('release notes require an exact nonempty version section', () => {
  assert.equal(releaseNotesFor(changelog, '1.2.3'), notes)
  assert.throws(() => releaseNotesFor(changelog, '1.2'), /no .* release section/)
  assert.throws(() => releaseNotesFor('## 1.2.3\n\n## 1.2.2\nold', '1.2.3'), /empty/)
})

test('release notes past a store limit keep whole bullets and link the full notes', () => {
  const long = '- first change\n  - its detail\n- second change\n- third change'
  assert.equal(fitReleaseNotes(long, long.length, 'https://x.test'), long)
  assert.equal(
    fitReleaseNotes(long, 59, 'https://x.test'),
    '- first change\n  - its detail\n\nFull notes: https://x.test',
  )
  assert.equal(fitReleaseNotes(long, 30, 'https://x.test'), 'Full notes: https://x.test')
})

test('a pending note stays immutable and describes one atomic app change', () => {
  assert.equal(
    validatePendingUserscriptChangeset({ current: changeset, base: changeset, path: 'note.md' }),
    true,
  )
  assert.throws(
    () =>
      validatePendingUserscriptChangeset({
        current: `${changeset}\n`,
        base: changeset,
        path: 'note.md',
      }),
    /new Changeset/,
  )
  assert.throws(
    () =>
      validateUserscriptChangeset(
        changeset.replace('Preserve template placement.', 'Fix placement. Also change colors.'),
      ),
    /one complete sentence/,
  )
  assert.equal(
    validateUserscriptChangeset(`${changeset}\n- Keep the original folder on refusal.\n`),
    true,
  )
  assert.throws(
    () =>
      assertNoMixedPackageKinds({
        content: changeset.replace('---\n\n', '"@caelestis/shared": patch\n---\n\n'),
        ignoredPackages: new Set(['@caelestis/shared']),
        path: 'mixed.md',
      }),
    /do not mix/,
  )
})

test('the app and archiver releases each version only their own pending Changesets', (t) => {
  const scope = fileURLToPath(new URL('./release-scope.mjs', import.meta.url))
  const config = JSON.parse(
    readFileSync(new URL('../../.changeset/config.json', import.meta.url), 'utf8'),
  )
  const legacy = "---\n'@caelestis/timelapse': minor\n---\n\nOlder change.\n"
  const workspace = () => {
    const root = mkdtempSync(join(tmpdir(), 'caelestis-release-split-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'package.json'), '{ "name": "root", "private": true }\n')
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n')
    for (const [directory, app, version] of [
      ['frontend', 'frontend', '1.0.0'],
      ['museum', 'wplace-museum', '0.2.0'],
    ]) {
      mkdirSync(join(root, 'apps', directory), { recursive: true })
      writeFileSync(
        join(root, 'apps', directory, 'package.json'),
        JSON.stringify({ name: `@caelestis/${app}`, version, private: true }),
      )
    }
    mkdirSync(join(root, '.changeset'))
    // The real changelog module resolves only inside the repository.
    writeFileSync(
      join(root, '.changeset', 'config.json'),
      JSON.stringify({ ...config, changelog: false }),
    )
    // Include a pending note from before the package rename.
    writeFileSync(join(root, '.changeset', 'legacy.md'), legacy)
    // Through the documented command: the shared config must offer the museum.
    for (const [bump, name, summary] of [
      ['--patch', '@caelestis/frontend', 'App.'],
      ['--patch', '@caelestis/wplace-museum', 'Archiver.'],
    ]) {
      execFileSync(process.execPath, [scope, 'all', 'add', bump, name, '-m', summary], {
        cwd: root,
        stdio: 'pipe',
      })
    }
    return root
  }
  // Versions as the release does, then checks the shared config came back as it was.
  const version = (root, side) => {
    const config = join(root, '.changeset', 'config.json')
    const shared = readFileSync(config, 'utf8')
    const run = spawnSync(process.execPath, [scope, side, 'version'], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(readFileSync(config, 'utf8'), shared)
    return run.status
  }
  const state = (root) => ({
    frontend: JSON.parse(readFileSync(join(root, 'apps/frontend/package.json'), 'utf8')).version,
    timelapse: JSON.parse(readFileSync(join(root, 'apps/museum/package.json'), 'utf8')).version,
    pending: readdirSync(join(root, '.changeset'))
      .filter((file) => file.endsWith('.md'))
      .map((file) => readFileSync(join(root, '.changeset', file), 'utf8'))
      .map((content) => content.match(/@caelestis\/([\w-]+)/)?.[1])
      .sort(),
  })

  // Whichever release runs first must leave the other's Changeset, and its notes, pending.
  const appFirst = workspace()
  // The ref already contains the old minor note. Only the patch added since then should count.
  const git = (...args) => execFileSync('git', args, { cwd: appFirst, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('add', '.changeset/legacy.md')
  git('-c', 'user.name=Test', '-c', 'user.email=t@t', 'commit', '--no-gpg-sign', '-m', 'base')
  git('add', '.changeset')
  const report = join(appFirst, 'status.json')
  execFileSync(process.execPath, [scope, 'all', 'status', '--since', 'HEAD', '--output', report], {
    cwd: appFirst,
    stdio: 'pipe',
  })
  const { releases } = JSON.parse(readFileSync(report, 'utf8'))
  assert.equal(releases.find((r) => r.name === '@caelestis/wplace-museum')?.newVersion, '0.2.1')

  assert.equal(version(appFirst, 'apps'), 0)
  assert.equal(readFileSync(join(appFirst, '.changeset', 'legacy.md'), 'utf8'), legacy)
  assert.deepEqual(state(appFirst), {
    frontend: '1.0.1',
    timelapse: '0.2.0',
    pending: ['timelapse', 'wplace-museum'],
  })
  assert.equal(version(appFirst, 'archiver'), 0)
  assert.deepEqual(state(appFirst), { frontend: '1.0.1', timelapse: '0.3.0', pending: [] })

  const archiverFirst = workspace()
  assert.equal(version(archiverFirst, 'archiver'), 0)
  assert.deepEqual(state(archiverFirst), {
    frontend: '1.0.0',
    timelapse: '0.3.0',
    pending: ['frontend'],
  })

  // Changesets rejects a note mixing both; the config still comes back as it was.
  const mixed = workspace()
  writeFileSync(
    join(mixed, '.changeset', 'mixed.md'),
    '---\n"@caelestis/frontend": patch\n"@caelestis/wplace-museum": patch\n---\n\nBoth.\n',
  )
  assert.notEqual(version(mixed, 'apps'), 0)
  assert.equal(readFileSync(join(mixed, '.changeset', 'legacy.md'), 'utf8'), legacy)
})

test('only the exact merged release commit from this repository authorizes publication', () => {
  const target = { sha: 'release-sha', repository: 'owner/project' }
  const pr = {
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: target.sha,
    base: { ref: 'main', repo: { full_name: target.repository } },
    head: { ref: 'changeset-release/main', repo: { full_name: target.repository } },
  }
  assert.equal(isReleaseMerge([pr], target), true)
  // Each release PR authorizes only its own release.
  const archiverPr = { ...pr, head: { ...pr.head, ref: 'changeset-release/archiver' } }
  assert.equal(isReleaseMerge([archiverPr], target, 'archiver'), true)
  assert.equal(isReleaseMerge([archiverPr], target), false)
  assert.equal(isReleaseMerge([pr], target, 'archiver'), false)
  for (const invalid of [
    { ...pr, merged_at: null },
    { ...pr, merge_commit_sha: 'other' },
    { ...pr, base: { ref: 'other' } },
    { ...pr, base: { ...pr.base, repo: { full_name: 'other/project' } } },
    { ...pr, head: { ...pr.head, ref: 'feature' } },
    { ...pr, head: { ...pr.head, repo: { full_name: 'fork/project' } } },
  ])
    assert.equal(isReleaseMerge([invalid], target), false)
})

test('release check reuse requires successful PR runs of both workflows for the exact same head', () => {
  const pr = {
    head: {
      sha: 'a'.repeat(40),
      ref: 'changeset-release/main',
      repo: { full_name: 'mia-cx/Caelestis' },
    },
  }
  const runs = ['portable-ci', 'userscript-ci'].map((name) => ({
    event: 'pull_request',
    path: `.github/workflows/${name}.yml@refs/heads/main`,
    head_sha: pr.head.sha,
    head_branch: pr.head.ref,
    head_repository: { full_name: pr.head.repo.full_name },
    // GitHub empties this list after the PR merges (ditherette #484).
    pull_requests: [],
    status: 'completed',
    conclusion: 'success',
  }))
  assert.equal(releaseValidated(runs, pr), true)
  assert.equal(releaseValidated([], pr), false)
  for (const index of [0, 1]) {
    assert.equal(
      releaseValidated(
        runs.filter((_, i) => i !== index),
        pr,
      ),
      false,
    )
    for (const invalid of [
      { event: 'push' },
      { path: '.github/workflows/other.yml' },
      { head_sha: 'b'.repeat(40) },
      { head_branch: 'feature' },
      { head_repository: { full_name: 'fork/Caelestis' } },
      { head_repository: null },
      { status: 'in_progress' },
      { conclusion: 'failure' },
      { conclusion: 'cancelled' },
      { conclusion: 'skipped' },
    ]) {
      const changed = runs.map((run, i) => (i === index ? { ...run, ...invalid } : run))
      assert.equal(releaseValidated(changed, pr), false, JSON.stringify(invalid))
      // An unrelated or failed run must not hide an earlier success.
      assert.equal(releaseValidated([...changed, runs[index]], pr), true)
    }
  }
})

test('release reuse fetches a squash-merged head and fails closed on tree, API, and ref errors', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'caelestis-release-validation-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const source = join(directory, 'source')
  const checkout = join(directory, 'checkout')
  mkdirSync(source)
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(source, 'init', '-b', 'main')
  git(source, 'config', 'user.name', 'Release test')
  git(source, 'config', 'user.email', 'release@example.test')
  git(source, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(source, 'app'), 'before')
  git(source, 'add', 'app')
  git(source, 'commit', '-m', 'base')
  git(source, 'checkout', '-b', 'release-head')
  writeFileSync(join(source, 'app'), 'release')
  git(source, 'commit', '-am', 'release PR head')
  const head = git(source, 'rev-parse', 'HEAD')
  git(source, 'update-ref', 'refs/pull/123/head', head)
  git(source, 'checkout', 'main')
  writeFileSync(join(source, 'app'), 'release')
  git(source, 'commit', '-am', 'squash release')
  const sha = git(source, 'rev-parse', 'HEAD')
  const releaseTree = git(source, 'rev-parse', 'HEAD^{tree}')
  git(source, 'checkout', '-b', 'synthetic-merge')
  writeFileSync(join(source, 'capability'), 'present only in the tested synthetic merge')
  git(source, 'add', 'capability')
  git(source, 'commit', '-m', 'main-only capability in synthetic merge')
  const syntheticTree = git(source, 'rev-parse', 'HEAD^{tree}')
  git(source, 'checkout', 'main')
  git(directory, 'clone', '--no-local', '--depth=1', '--branch=main', source, checkout)
  assert.throws(() => git(checkout, 'cat-file', '-e', head))
  const repository = 'mia-cx/Caelestis'
  const pr = {
    number: 123,
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: sha,
    base: { ref: 'main', repo: { full_name: repository } },
    head: { sha: head, ref: 'changeset-release/main', repo: { full_name: repository } },
  }
  writeFileSync(
    join(directory, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(process.env.REQUEST_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.argv[2] === 'run') {
  const directory = process.argv[process.argv.indexOf('--dir') + 1];
  fs.mkdirSync(directory, { recursive: true });
  if (process.env.MISSING_EVIDENCE !== 'true') {
    const tree = process.argv[4] === process.env.DIFFERENT_RUN ? process.env.TESTED_TREE : process.env.RELEASE_TREE;
    fs.writeFileSync(directory + '/release-check-tree.txt', tree + '\\n');
  }
  process.exit(0);
}
if (process.env.API_ERROR === 'true') process.exit(1);
const workflow = process.argv[3].split('/workflows/')[1].split('/runs')[0];
console.log(JSON.stringify([{ workflow_runs: [{
  id: workflow === 'portable-ci.yml' ? 101 : 102,
  event: 'pull_request', path: '.github/workflows/' + workflow,
  head_sha: process.env.PR_HEAD, head_branch: 'changeset-release/main',
  head_repository: { full_name: 'mia-cx/Caelestis' }, pull_requests: [],
  status: 'completed', conclusion: 'success'
}] }]));
`,
    { mode: 0o755 },
  )
  const script = fileURLToPath(new URL('./release-merge.mjs', import.meta.url))
  const run = (overrides = {}, pullRequests = [[pr]]) =>
    spawnSync(process.execPath, [script, sha, repository, 'validated'], {
      cwd: checkout,
      input: JSON.stringify(pullRequests),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GITHUB_OUTPUT: join(directory, 'output'),
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/main',
        REQUEST_LOG: join(directory, 'requests'),
        PR_HEAD: pullRequests[0]?.[0]?.head?.sha ?? head,
        RELEASE_TREE: releaseTree,
        ...overrides,
      },
    })
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(valid.stdout, 'validated=true\n', valid.stderr)
  assert.equal(readFileSync(join(directory, 'output'), 'utf8'), 'validated=true\n')
  const requests = readFileSync(join(directory, 'requests'), 'utf8')
    .trim()
    .split('\n')
    .filter((request) => JSON.parse(request)[0] === 'api')
  assert.equal(requests.length, 2)
  for (const [index, workflow] of ['portable-ci.yml', 'userscript-ci.yml'].entries()) {
    assert.deepEqual(JSON.parse(requests[index]), [
      'api',
      `repos/${repository}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&status=success&per_page=100`,
      '--paginate',
      '--slurp',
    ])
  }
  // Both successful runs must prove the actual checkout, not just match the PR head metadata.
  for (const runId of ['101', '102']) {
    const synthetic = run({ DIFFERENT_RUN: runId, TESTED_TREE: syntheticTree })
    assert.equal(synthetic.status, 0, synthetic.stderr)
    assert.equal(synthetic.stdout, 'validated=false\n')
  }
  const missingEvidence = run({ MISSING_EVIDENCE: 'true' })
  assert.equal(missingEvidence.status, 0, missingEvidence.stderr)
  assert.equal(missingEvidence.stdout, 'validated=false\n')
  assert.match(missingEvidence.stderr, /::warning::Unable to reuse/)
  writeFileSync(join(directory, 'requests'), '')
  for (const [overrides, pulls] of [
    [{ GITHUB_EVENT_NAME: 'workflow_dispatch' }, [[pr]]],
    [{ GITHUB_REF: 'refs/heads/staging' }, [[pr]]],
    [{}, []],
    [{}, [[{ ...pr, merge_commit_sha: 'other' }]]],
    [{ API_ERROR: 'true' }, [[pr]]],
    [{}, [[{ ...pr, head: { ...pr.head, sha: 'bad' } }]]],
  ]) {
    const result = run(overrides, pulls)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'validated=false\n')
  }
  // No new API calls for manual retries, staging pushes, or unrelated merges.
  assert.equal(readFileSync(join(directory, 'requests'), 'utf8').trim().split('\n').length, 1)
  writeFileSync(join(source, 'app'), 'different merge tree')
  git(source, 'commit', '-am', 'tree mismatch')
  const different = git(source, 'rev-parse', 'HEAD')
  git(source, 'update-ref', 'refs/pull/123/head', different)
  const mismatch = run({}, [[{ ...pr, head: { ...pr.head, sha: different } }]])
  assert.equal(mismatch.status, 0, mismatch.stderr)
  assert.equal(mismatch.stdout, 'validated=false\n')
  assert.match(mismatch.stderr, /::warning::Release tree differs/)
  git(source, 'update-ref', '-d', 'refs/pull/123/head')
  const missing = run()
  assert.equal(missing.status, 0, missing.stderr)
  assert.equal(missing.stdout, 'validated=false\n')
  assert.match(missing.stderr, /::warning::Unable to reuse/)
})

test('portable releases separate immutable versions from app-scoped moving aliases', () => {
  const identity = portableVersion('2.3.4', '5.6.7')
  const images = portableImages(identity, 'Example/Project')
  assert.equal(identity.chartVersion, '2.3.4+frontend.5.6.7')
  assert.deepEqual(
    images.map((image) => image.source),
    ['backend', 'frontend'],
  )
  assert.deepEqual(
    images.map((image) => image.aliases),
    [
      { immutable: ['2.3.4'], moving: ['2.3', '2', 'latest'] },
      { immutable: ['5.6.7'], moving: ['5.6', '5', 'latest'] },
    ],
  )
  assert.equal(images[0].registries.ghcr, 'ghcr.io/example/caelestis-backend')
  assert.equal(images[1].registries.ghcr, 'ghcr.io/example/caelestis-frontend')
  for (const version of ['01.2.3', '1.2', '1.2.3-beta', '../bad'])
    assert.throws(() => portableVersion(version, '1.0.0'))
  assert.throws(() => portableImages(identity, '../bad/repository'))
})

test('announcements preserve release identity and bound content without triggering mentions', () => {
  const [payload] = releaseAnnouncementPayloads({
    app: 'userscript',
    version: '1.2.3',
    tag: 'userscript-v1.2.3',
    notes,
    repository: 'owner/project',
  })
  assert.deepEqual(payload.allowed_mentions, { parse: [] })
  assert.match(payload.embeds[0].description, /Preserve template placement/)
  assert.match(payload.embeds[0].url, /owner\/project\/releases\/tag\/userscript-v1.2.3$/)
  const [timelapse] = releaseAnnouncementPayloads({
    app: 'timelapse',
    version: '0.1.0',
    tag: 'timelapse-v0.1.0',
    notes,
    repository: 'owner/project',
  })
  assert.equal(timelapse.embeds[0].title, 'Wplace Museum v0.1.0')
  assert.match(timelapse.embeds[0].url, /owner\/project\/releases\/tag\/timelapse-v0.1.0$/)
  assert.equal(timelapse.components[0].components[0].url, 'https://wplace.museum/')
  const huge = `### Patch Changes\n\n${Array.from({ length: 50 }, (_, i) => `- ${i}: ${'A'.repeat(250)}.`).join('\n')}`
  const [bounded] = releaseAnnouncementPayloads({
    app: 'frontend',
    version: '1.2.3',
    tag: 'frontend-v1.2.3',
    notes: huge,
    repository: 'owner/project',
  })
  assert.ok(bounded.embeds[0].description.length <= 4000)
  assert.match(bounded.embeds[0].description, /more changes/)
  assert.throws(
    () =>
      releaseAnnouncementPayloads({
        app: 'userscript',
        version: '1.2.3',
        tag: 'frontend-v1.2.3',
        notes,
        repository: 'owner/project',
      }),
    /tag does not match/,
  )
})

test('webhook delivery obeys rate limits and surfaces permanent refusal without real network access', async () => {
  const delays = []
  const requests = []
  await postReleaseAnnouncement({
    webhookUrl: 'https://discord.com/api/webhooks/test/fixture',
    payloads: [{ content: 'fixture' }],
    sleep: async (delay) => {
      delays.push(delay)
    },
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) })
      return requests.length === 1
        ? Response.json({ retry_after: 0.25 }, { status: 429 })
        : new Response(null, { status: 204 })
    },
  })
  assert.deepEqual(delays, [250])
  assert.equal(requests.length, 2)
  assert.equal(new URL(requests[0].url).searchParams.get('wait'), 'true')
  assert.deepEqual(requests[0].body, { content: 'fixture' })
  await assert.rejects(
    postReleaseAnnouncement({
      webhookUrl: 'https://discord.com/api/webhooks/test/fixture',
      payloads: [{}],
      fetchImpl: async () => new Response('refused', { status: 403 }),
    }),
    /403.*refused/,
  )
  await assert.rejects(
    postReleaseAnnouncement({
      webhookUrl: 'https://example.test/api/webhooks/test',
      payloads: [],
      fetchImpl: async () => {
        throw new Error('must not call')
      },
    }),
    /Discord webhook endpoint/,
  )
})

test('store submission skips every store whose credentials are missing', () => {
  const script = fileURLToPath(new URL('./extension-stores.mjs', import.meta.url))
  for (const store of ['chrome', 'edge', 'firefox']) {
    const output = execFileSync(process.execPath, [script, store, 'unread.zip', 'unread.zip'], {
      env: { PATH: process.env.PATH, CHROME_ITEM_ID: 'set', EDGE_PRODUCT_ID: 'set' },
      encoding: 'utf8',
    })
    assert.match(output, /^::notice::.*credentials are not set up; skipping/m)
  }
})

test('Firefox skips a missing public listing even when configured credentials are stale', () => {
  const script = fileURLToPath(new URL('./extension-stores.mjs', import.meta.url))
  const preload = `
    globalThis.fetch = async (url, init) => {
      if (url !== 'https://addons.mozilla.org/api/v5/addons/addon/caelestis@mia.cx/') {
        throw new Error('Unexpected request: ' + url)
      }
      return init?.headers?.authorization
        ? Response.json({ detail: 'Unknown JWT iss (issuer).' }, { status: 401 })
        : Response.json({ detail: 'Not found.' }, { status: 404 })
    }
  `
  const output = execFileSync(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(preload)}`,
      script,
      'firefox',
      'unread.zip',
      'unread.zip',
    ],
    {
      env: { PATH: process.env.PATH, AMO_JWT_ISSUER: 'stale', AMO_JWT_SECRET: 'stale' },
      encoding: 'utf8',
    },
  )
  assert.match(output, /has no addons.mozilla.org listing yet; skipping Firefox/)
})

test('the release PR closes exactly the issues its pull requests ship, once per rewrite', () => {
  const cases = [
    ['Ships #835', [835]],
    ['Ships [#835](https://github.com/mia-cx/Caelestis/issues/835)', [835]],
    ['ships https://github.com/mia-cx/Caelestis/issues/835 and Ships #12', [835, 12]],
    ['Closes #835\nPart of [#685](https://github.com/mia-cx/Caelestis/issues/685)', []],
    // Another repository's issue number would close the wrong local issue.
    [
      'Ships https://github.com/another/project/issues/7\nShips [#8](https://github.com/x/y/issues/8)',
      [],
    ],
    [null, []],
  ]
  for (const [body, issues] of cases) {
    assert.deepEqual(shippedIssues(body, 'mia-cx/Caelestis'), issues, String(body))
  }

  const action = '# Releases\n## @caelestis/userscript@1.1.0\n'
  const once = releaseBody(action, [12, 835])
  assert.match(once, /\nCloses #12\nCloses #835\n$/)
  // changesets/action rewrites the body on every push to main, and a rerun may also see it already listed.
  assert.equal(releaseBody(once, [12, 835]), once)
  assert.equal(releaseBody(once, []), action)
})

test('the release-issues step hands the rewritten body to gh', () => {
  const directory = mkdtempSync(join(tmpdir(), 'caelestis-release-issues-'))
  try {
    mkdirSync(join(directory, '.changeset'))
    const capturedBody = join(directory, 'body.md')
    writeFileSync(
      join(directory, 'gh'),
      `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'pr' && args[1] === 'view') {
  console.log(JSON.stringify({ body: '# Releases\\n' }))
} else if (args[0] === 'pr' && args[1] === 'edit') {
  const file = args[args.indexOf('--body-file') + 1]
  writeFileSync(${JSON.stringify(capturedBody)}, readFileSync(file === '-' ? 0 : file))
} else {
  throw new Error('Unexpected gh arguments: ' + args.join(' '))
}
`,
      { mode: 0o755 },
    )
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('./release-issues.mjs', import.meta.url)),
        'close',
        '123',
        'owner/project',
        '12 835',
      ],
      {
        cwd: directory,
        env: { ...process.env, PATH: `${directory}:${process.env.PATH}` },
      },
    )
    assert.match(
      readFileSync(capturedBody, 'utf8'),
      /^# Releases\n[\s\S]*\nCloses #12\nCloses #835\n$/,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
