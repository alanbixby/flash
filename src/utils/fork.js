import catalog from '../agnos-catalog.json'
import config from '../config'
import { parseAgnosVersion } from './version'

// Where openpilot and its forks keep the AGNOS manifests (same list as scripts/update-agnos-catalog.mjs)
const MANIFEST_DIRS = ['openpilot/common/hardware/comma', 'openpilot/common/hardware/tici', 'system/hardware/tici']
const BOOT_CHAIN = ['xbl', 'xbl_config', 'abl', 'aop', 'devcfg']
const COMMIT = /^[0-9a-f]{40}$/
const PATH_PART = /^[\w.-]+$/

/**
 * @typedef {{ host: 'github'|'gitlab', repo: string, branch: string|null, orRepo?: string }} ForkSource
 *   branch: null for the repository's default branch
 *   orRepo: for author/x, the repository author/x, whose default branch is used if author/openpilot has no branch x
 * @typedef {ForkSource & { commit: string, version: string, manifestUrl: string, images: object[] }} Fork
 */

function validBranch(branch) {
  return branch.length <= 200 && /^[\w./-]+$/.test(branch) && !branch.includes('..') &&
    branch.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'))
}

function validRepo(host, repo) {
  const parts = repo.split('/')
  const depth = host === 'github' ? parts.length === 2 : parts.length >= 2
  return depth && parts.every((part) => PATH_PART.test(part) && part !== '.' && part !== '..')
}

/**
 * Read a fork branch from what someone typed:
 * - https://github.com/owner/repo/tree/branch, https://gitlab.com/group/project/-/tree/branch
 * - github.com/owner/repo@branch, gitlab.com/group/project@branch, gitlab:group/project@branch
 * - owner/repo@branch (GitHub)
 * - author/branch (GitHub, repo author/openpilot, as openpilot's tooling reads it; else the repository author/branch)
 * - any of the repository forms without a branch: the default branch
 *
 * @param {string} input
 * @returns {ForkSource}
 */
export function parseForkSource(input) {
  let text = input.trim()
  let host = 'github'
  let branch = null
  let orRepo = null
  const url = text.match(/^(?:https?:\/\/)?(?:www\.)?(github\.com|gitlab\.com)\/(.+)$/i)
  if (url) {
    host = url[1].toLowerCase() === 'gitlab.com' ? 'gitlab' : 'github'
    text = url[2]
    const tree = text.match(host === 'gitlab' ? /^(.+?)\/-\/tree\/(.+)$/ : /^([^/]+\/[^/]+)\/tree\/(.+)$/)
    if (tree) [, text, branch] = tree
  } else if (/^gitlab:/i.test(text)) {
    host = 'gitlab'
    text = text.slice('gitlab:'.length)
  } else if (/^github:/i.test(text)) {
    text = text.slice('github:'.length)
  }
  if (branch === null) {
    const at = text.lastIndexOf('@')
    if (at >= 0) {
      branch = text.slice(at + 1)
      text = text.slice(0, at)
    } else if (!url && host === 'github' && text.includes('/') && !/^[^/]+\/openpilot\/*$/.test(text)) {
      // author/branch, as openpilot's own tooling reads it: that author's fork named openpilot
      const slash = text.indexOf('/')
      branch = text.slice(slash + 1)
      const asRepo = text.replace(/\/+$/, '').replace(/\.git$/, '')
      if (validRepo('github', asRepo)) orRepo = asRepo // or it may be a repository, like sunnypilot/sunnypilot
      text = `${text.slice(0, slash)}/openpilot`
    }
    // otherwise a repository without a branch: its default branch
  }
  const repo = text.replace(/\/+$/, '').replace(/\.git$/, '')
  if (!validRepo(host, repo)) throw new Error(`"${repo}" isn't a ${host === 'gitlab' ? 'GitLab' : 'GitHub'} repository path`)
  if (branch !== null && !validBranch(branch)) throw new Error(`"${branch}" isn't a branch name`)
  return orRepo && orRepo !== repo ? { host, repo, branch, orRepo } : { host, repo, branch }
}

async function request(url, { json = true, optional = false, missing = [404] } = {}) {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) })
  if (optional && missing.includes(response.status)) return null
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered HTTP ${response.status}`)
  return json ? response.json() : response.text()
}

const gitlabProject = (repo) => `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}/repository`

/** @returns {Promise<string>} the commit the branch points at */
async function branchCommit({ host, repo, branch }) {
  const commit = host === 'gitlab'
    ? (await request(`${gitlabProject(repo)}/branches/${encodeURIComponent(branch)}`, { optional: true }))?.commit?.id
    // GitHub answers 422 ("No commit found") for a branch an existing repository doesn't have
    : (await request(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, { optional: true, missing: [404, 422] }))?.sha
  return COMMIT.test(commit ?? '') ? commit : null
}

/** The repository's default branch and its commit, or null if there's no such public repository */
async function onDefaultBranch(host, repo) {
  const info = await request(host === 'gitlab'
    ? `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}`
    : `https://api.github.com/repos/${repo}`, { optional: true })
  const branch = info?.default_branch
  if (typeof branch !== 'string' || !validBranch(branch)) return null
  const source = { host, repo, branch }
  const commit = await branchCommit(source)
  return commit ? { source, commit } : null
}

/**
 * The branch's commit: the default branch's without a branch, and for author/x that isn't a branch of
 * author/openpilot, the default branch of the repository author/x
 *
 * @param {ForkSource} source
 * @returns {Promise<{ source: ForkSource, commit: string }>}
 */
async function findCommit({ orRepo, ...source }) {
  const { host, repo, branch } = source
  if (branch === null) {
    const found = await onDefaultBranch(host, repo)
    if (found) return found
    throw new Error(`Can't find the repository ${repo} (it must be public)`)
  }
  const commit = await branchCommit(source)
  if (commit) return { source, commit }
  const found = orRepo && await onDefaultBranch(host, orRepo)
  if (found) return found
  throw new Error(`Can't find branch ${branch} in ${repo}${orRepo ? `, or a repository ${orRepo}` : ''} (it must be public)`)
}

/** URL of a file at a commit */
export function fileUrl(host, repo, commit, path) {
  return host === 'gitlab'
    ? `${gitlabProject(repo)}/files/${encodeURIComponent(path)}/raw?ref=${commit}`
    : `https://raw.githubusercontent.com/${repo}/${commit}/${path}`
}

// sunnypilot omits the blank userdata images. Only borrow those from the pinned base
// release if the fork supplies every other partition and uses the same six GPTs.
async function withSunnypilotUserdata(images, version) {
  const base = version.split('-')[0]
  const release = config.agnosVersions.find((entry) => entry.version === base)
  if (!release) throw new Error(`No pinned AGNOS ${base} release for sunnypilot's missing userdata images`)

  const stock = await request(release.manifest)
  const userdata = stock.filter((image) => image.name.startsWith('userdata_') && !image.gpt)
  const layout = stock.filter((image) => !image.name.startsWith('userdata_'))
  const luns = layout.filter((image) => image.gpt).map((image) => image.gpt.lun).sort()
  const matches = layout.every((expected) => {
    const image = images.find((item) => item.name === expected.name)
    if (!image) return false
    if (!expected.gpt) return !image.gpt
    return image.hash_raw === expected.hash_raw && image.gpt?.lun === expected.gpt.lun &&
      image.gpt.start_sector === expected.gpt.start_sector && image.gpt.num_sectors === expected.gpt.num_sectors
  })
  if (!matches || images.length !== layout.length || luns.join() !== '0,1,2,3,4,5' || !userdata.length) {
    throw new Error(`sunnypilot's partition layout doesn't match AGNOS ${base} for userdata`)
  }
  return [...images, ...userdata]
}

/**
 * Find the AGNOS a fork branch uses: its version and full partition manifest, pinned to the branch's
 * current commit. agnos.json images replace the matching all-partitions.json entries, as for comma's builds.
 *
 * @param {ForkSource} source
 * @returns {Promise<Fork>}
 */
export async function resolveFork(input) {
  const { source, commit } = await findCommit(input)
  const { host, repo } = source
  const file = (path, options) => request(fileUrl(host, repo, commit, path), options)

  const version = parseAgnosVersion(await file('launch_env.sh', { json: false, optional: true }))
  if (!version) throw new Error(`${repo}@${source.branch} doesn't pin an AGNOS version in launch_env.sh`)

  for (const dir of MANIFEST_DIRS) {
    const agnos = await file(`${dir}/agnos.json`, { optional: true })
    if (!agnos) continue
    const partitions = await file(`${dir}/all-partitions.json`, { optional: true })
    if (!Array.isArray(agnos) || !Array.isArray(partitions)) {
      throw new Error(`${repo}@${source.branch} has no full partition manifest (${dir}/all-partitions.json)`)
    }
    let images = partitions.map((image) => agnos.find((a) => a?.name === image?.name) ?? image)
    // GitHub redirects the short form sunnypilot/<branch> through sunnypilot/openpilot.
    const sunnypilot = host === 'github' && /^sunnypilot\/(sunnypilot|openpilot)$/i.test(repo)
    if (sunnypilot && /-sunnypilot\.\d+$/.test(version) && !images.some((image) => image.name.startsWith('userdata'))) {
      images = await withSunnypilotUserdata(images, version)
    }
    return { ...source, commit, version, manifestUrl: fileUrl(host, repo, commit, `${dir}/all-partitions.json`), images }
  }
  throw new Error(`${repo}@${source.branch} has no AGNOS manifest`)
}

/**
 * Whether a manifest's boot chain is one comma shipped for this device (agnos-catalog.json bootChains).
 *
 * @param {{ name: string, hash_raw?: string, hash?: string }[]} images manifest JSON or ManifestImages
 * @param {string} device tici, tizi or mici
 * @param {object[]} [chains]
 */
export function isKnownBootChain(images, device, chains = catalog.bootChains) {
  const hash = (name) => {
    const image = images.find((i) => i.name === name)
    return image?.hash_raw ?? image?.hash
  }
  return chains.some((chain) => chain.devices.includes(device) && BOOT_CHAIN.every((name) => hash(name) === chain[name]))
}
