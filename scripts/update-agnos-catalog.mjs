// Regenerates src/agnos-catalog.json with:
// - nightly: AGNOS versions that shipped on openpilot master between releases, each pinned to the
//   master commit that adopted it (only builds with a full partition manifest whose images still exist)
// - branches: the AGNOS version each branch in config.trackedBranches uses right now, set only when
//   the branch uses comma's build of that version
// - bootChains: every boot chain (xbl, xbl_config, abl, aop, devcfg) comma has shipped, with the devices
//   it was shipped for; a fork's AGNOS must use one of these for the device (src/utils/fork.js)
// Run by .github/workflows/update-agnos-catalog.yml, or by hand: node scripts/update-agnos-catalog.mjs
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import config from '../src/config.js'
import { compareVersions } from '../src/utils/version.js'

const RAW = 'https://raw.githubusercontent.com'
// Where openpilot has kept the manifests over time
const MANIFEST_DIRS = ['openpilot/common/hardware/comma', 'openpilot/common/hardware/tici', 'system/hardware/tici']
// The full partition manifest that flashing needs first appeared on master in February 2025
const SINCE = '2025-02-01T00:00:00Z'
// Device support for builds that never shipped in a release: comma three support ended with
// AGNOS 12.8 (openpilot v0.10.0) and comma four support started with AGNOS 15.1 (openpilot v0.10.2)
const LAST_TICI_VERSION = '12.8'
const FIRST_MICI_VERSION = '15.1'
const USERDATA_IMAGES = {
  tici: ['userdata_30'],
  tizi: ['userdata_89', 'userdata_90'],
  mici: ['userdata_89', 'userdata_90'],
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {string} url
 * @param {{ json?: boolean, optional?: boolean }} [options] optional: resolve to null on 404
 */
async function get(url, { json = false, optional = false } = {}) {
  const headers = url.startsWith('https://api.github.com/') && process.env.GITHUB_TOKEN
    ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {}
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers }).catch((err) => err)
    if (response instanceof Response) {
      if (response.status === 404 && optional) return null
      if (response.ok) return json ? response.json() : response.text()
    }
    if (attempt === 3) throw new Error(`GET ${url} failed: ${response instanceof Response ? response.status : response}`)
    await sleep(1000 * attempt)
  }
}

/** @param {string|null} launchEnv contents of launch_env.sh */
export function parseAgnosVersion(launchEnv) {
  const version = launchEnv?.match(/AGNOS_VERSION="([^"]+)"/)?.[1]
  return /^\d+(\.\d+)*$/.test(version ?? '') ? version : null
}

/**
 * The AGNOS versions master adopted, each with the first commit that adopted it, leaving out
 * versions that were reverted (followed by an older version).
 *
 * @param {{ version: string, sha: string, date: string }[]} commits oldest first
 */
export function versionTimeline(commits) {
  const changes = commits.filter((commit, i) => commit.version !== commits[i - 1]?.version)
  const seen = new Set()
  return changes
    .filter((change, i) => !changes[i + 1] || compareVersions(changes[i + 1].version, change.version) > 0)
    .filter((change) => !seen.has(change.version) && seen.add(change.version))
}

/**
 * @param {string} version
 * @param {string[]} imageNames names of the non-GPT images in the manifest
 */
export function supportedDevices(version, imageNames) {
  return Object.keys(USERDATA_IMAGES).filter((device) =>
    USERDATA_IMAGES[device].every((name) => imageNames.includes(name)) &&
    (device !== 'tici' || compareVersions(version, LAST_TICI_VERSION) <= 0) &&
    (device !== 'mici' || compareVersions(version, FIRST_MICI_VERSION) >= 0))
}

export const BOOT_CHAIN = ['xbl', 'xbl_config', 'abl', 'aop', 'devcfg']

/**
 * The distinct boot chains in a set of builds, each with every device a build using it supports.
 *
 * @param {{ devices: string[], agnos: { name: string, hash_raw: string }[] }[]} builds
 * @returns {Record<string, string|string[]>[]} sorted, e.g. { devices: ['mici'], xbl: '...', ... }
 */
export function bootChains(builds) {
  const chains = new Map()
  for (const { devices, agnos } of builds) {
    const chain = Object.fromEntries(BOOT_CHAIN.map((name) => [name, agnos.find((image) => image.name === name)?.hash_raw]))
    if (Object.values(chain).some((hash) => !/^[0-9a-f]{64}$/.test(hash ?? ''))) continue
    const key = BOOT_CHAIN.map((name) => chain[name]).join()
    const entry = chains.get(key) ?? { devices: [], ...chain }
    entry.devices = [...new Set([...entry.devices, ...devices])].sort()
    chains.set(key, entry)
  }
  return [...chains.values()].sort((a, b) => BOOT_CHAIN.map((n) => a[n]).join().localeCompare(BOOT_CHAIN.map((n) => b[n]).join()))
}

/** Whether two agnos.json manifests point at the same images */
export function sameImages(a, b) {
  const key = (manifest) => JSON.stringify(manifest.map((image) => `${image.name} ${image.url}`).sort())
  return key(a) === key(b)
}

/** @returns {Promise<{ url: string, agnos: object[] } | null>} agnos.json of a repo at a ref */
async function loadAgnos(repo, ref) {
  for (const dir of MANIFEST_DIRS) {
    const url = `${RAW}/${repo}/${ref}/${dir}/agnos.json`
    const agnos = await get(url, { json: true, optional: true })
    if (agnos) return { url, agnos }
  }
  return null
}

/** Full partition manifest at a ref, with agnos.json images replacing stale entries (like getManifest) */
async function loadManifest(repo, ref) {
  for (const dir of MANIFEST_DIRS) {
    const url = `${RAW}/${repo}/${ref}/${dir}/all-partitions.json`
    const partitions = await get(url, { json: true, optional: true })
    if (!partitions) continue
    const agnos = await get(url.replace('all-partitions', 'agnos'), { json: true })
    return { url, agnos, images: partitions.map((image) => agnos.find((a) => a.name === image.name) ?? image) }
  }
  return null
}

/** Image URLs that comma's CDN no longer serves. Throws if the CDN can't be checked. */
async function missingImages(urls) {
  const queue = [...new Set(urls)]
  const missing = new Set()
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (queue.length) {
      const url = queue.pop()
      for (let attempt = 1; ; attempt++) {
        const response = await fetch(url, { method: 'HEAD' }).catch((err) => err)
        if (response instanceof Response && (response.ok || [403, 404, 410].includes(response.status))) {
          if (!response.ok) missing.add(url)
          break
        }
        if (attempt === 3) throw new Error(`HEAD ${url} failed: ${response instanceof Response ? response.status : response}`)
        await sleep(1000 * attempt)
      }
    }
  }))
  return missing
}

/** The current release manifests (config.manifests.release_<device>), which may be newer than agnosVersions */
async function latestReleases() {
  return Promise.all(Object.entries(config.manifests)
    .filter(([key]) => key.startsWith('release_'))
    .map(async ([key, url]) => ({ devices: [key.slice('release_'.length)], agnos: await get(url.replace('all-partitions', 'agnos'), { json: true }) })))
}

async function masterCommits() {
  const commits = []
  for (let page = 1; ; page++) {
    const batch = await get(`https://api.github.com/repos/commaai/openpilot/commits?sha=master&path=launch_env.sh&since=${SINCE}&per_page=100&page=${page}`, { json: true })
    commits.push(...batch)
    if (batch.length < 100) return commits.reverse()
  }
}

async function main() {
  console.log('Reading AGNOS versions from openpilot master...')
  const commits = []
  for (const commit of await masterCommits()) {
    const version = parseAgnosVersion(await get(`${RAW}/commaai/openpilot/${commit.sha}/launch_env.sh`))
    if (version) commits.push({ version, sha: commit.sha, date: commit.commit.committer.date.slice(0, 10) })
  }

  const builds = []
  for (const { version, sha, date } of versionTimeline(commits)) {
    const manifest = await loadManifest('commaai/openpilot', sha)
    if (!manifest) {
      // Expected for master commits from before the full manifest existed; otherwise it moved again
      console.warn(`Skipping AGNOS ${version} (${sha}): no all-partitions.json in ${MANIFEST_DIRS.join(', ')}`)
      continue
    }
    const luns = manifest.images.filter((image) => image.gpt).map((image) => image.gpt.lun).sort((a, b) => a - b)
    const devices = supportedDevices(version, manifest.images.filter((image) => !image.gpt).map((image) => image.name))
    if (luns.join() !== '0,1,2,3,4,5' || !devices.length) {
      console.warn(`Skipping AGNOS ${version} (${sha}): incomplete manifest`)
      continue
    }
    builds.push({ version, date, commit: sha, devices, manifest: manifest.url, images: manifest.images, agnos: manifest.agnos })
  }

  const missing = await missingImages(builds.flatMap((build) => build.images.map((image) => image.url)))
  const available = builds.filter((build) => {
    const gone = build.images.some((image) => missing.has(image.url))
    if (gone) console.warn(`Skipping AGNOS ${build.version}: images no longer on comma's CDN`)
    return !gone
  })

  console.log('Reading tracked branches...')
  const releases = await Promise.all(config.agnosVersions.map(async (release) => ({
    version: release.version,
    devices: release.devices,
    agnos: await get(release.manifest.replace('all-partitions', 'agnos'), { json: true }),
  })))
  const known = [...releases, ...available]
  const branches = []
  for (const { fork, name, repo, branch, devices } of config.trackedBranches) {
    const version = parseAgnosVersion(await get(`${RAW}/${repo}/${branch}/launch_env.sh`, { optional: true }))
    const manifest = version && await loadAgnos(repo, branch)
    const match = manifest && known.find((build) => build.version === version && sameImages(build.agnos, manifest.agnos))
    if (!match) console.warn(`${repo}@${branch}: ${version ? `AGNOS ${version} is not a comma build this flasher has` : 'no AGNOS version found'}`)
    branches.push({ fork, name, repo, branch, devices, version: match ? version : null })
  }

  const releaseVersions = new Set(config.agnosVersions.map((release) => release.version))
  const catalog = {
    nightly: available
      .filter((build) => !releaseVersions.has(build.version))
      .sort((a, b) => compareVersions(b.version, a.version))
      .map(({ version, date, commit, devices, manifest }) => ({ version, date, commit, devices, manifest })),
    branches,
    bootChains: bootChains([...known, ...await latestReleases()]),
  }

  const catalogPath = fileURLToPath(new URL('../src/agnos-catalog.json', import.meta.url))
  const json = `${JSON.stringify(catalog, null, 2)}\n`
  if (json === await readFile(catalogPath, 'utf8').catch(() => '')) {
    console.log('AGNOS catalog unchanged')
    return
  }
  await writeFile(catalogPath, json)
  console.log(`AGNOS catalog updated: ${catalog.nightly.length} nightly versions, ${branches.filter((b) => b.version).length}/${branches.length} branches matched`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
