import { expect, test } from 'vitest'

import catalog from './agnos-catalog.json'
import config from './config'
import { compareVersions } from './utils/version'

// Offline checks on scripts/update-agnos-catalog.mjs output, which is committed by a scheduled job

test('nightly builds are pinned to the openpilot master commit that adopted them', () => {
  for (const build of catalog.nightly) {
    expect(build.version).toMatch(/^\d+(\.\d+)*$/)
    expect(build.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(build.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(build.manifest).toMatch(new RegExp(`^https://raw\\.githubusercontent\\.com/commaai/openpilot/${build.commit}/.+/all-partitions\\.json$`))
    expect(build.devices.length).toBeGreaterThan(0)
    expect(['tici', 'tizi', 'mici']).toEqual(expect.arrayContaining(build.devices))
  }
})

test('nightly builds are unique, newest first, and not openpilot releases', () => {
  const versions = catalog.nightly.map((build) => build.version)
  expect(versions).toEqual([...versions].sort((a, b) => compareVersions(b, a)))
  expect(new Set(versions).size).toBe(versions.length)
  for (const release of config.agnosVersions) expect(versions).not.toContain(release.version)
})

test('tracked branches point at versions the flasher has', () => {
  const known = [...config.agnosVersions, ...catalog.nightly].map((entry) => entry.version)
  expect(catalog.branches.map(({ repo, branch }) => `${repo}@${branch}`), 'run node scripts/update-agnos-catalog.mjs after editing config.trackedBranches')
    .toEqual(config.trackedBranches.map(({ repo, branch }) => `${repo}@${branch}`))
  for (const branch of catalog.branches) {
    if (branch.version !== null) expect(known).toContain(branch.version)
  }
})
