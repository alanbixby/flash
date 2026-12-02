import catalog from '../agnos-catalog.json'

// Where openpilot and its forks keep the AGNOS manifests (same list as scripts/update-agnos-catalog.mjs)
const MANIFEST_DIRS = ['openpilot/common/hardware/comma', 'openpilot/common/hardware/tici', 'system/hardware/tici']
const BOOT_CHAIN = ['xbl', 'xbl_config', 'abl', 'aop', 'devcfg']
const COMMIT = /^[0-9a-f]{40}$/
const PATH_PART = /^[\w.-]+$/

/**
 * @typedef {{ host: 'github'|'gitlab', repo: string, branch: string }} ForkSource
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
 *
 * @param {string} input
 * @returns {ForkSource}
 */
export function parseForkSource(input) {
  let text = input.trim()
  let host = 'github'
  let branch = null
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
    if (at < 0) throw new Error('Add the branch, like owner/repo@branch')
    branch = text.slice(at + 1)
    text = text.slice(0, at)
  }
  const repo = text.replace(/\/+$/, '').replace(/\.git$/, '')
  if (!validRepo(host, repo)) throw new Error(`"${repo}" isn't a ${host === 'gitlab' ? 'GitLab' : 'GitHub'} repository path`)
  if (!validBranch(branch)) throw new Error(`"${branch}" isn't a branch name`)
  return { host, repo, branch }
}

async function request(url, { json = true, optional = false } = {}) {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) })
  if (response.status === 404 && optional) return null
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered HTTP ${response.status}`)
  return json ? response.json() : response.text()
}

const gitlabProject = (repo) => `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}/repository`

/** @returns {Promise<string>} the commit the branch points at */
async function branchCommit({ host, repo, branch }) {
  const commit = host === 'gitlab'
    ? (await request(`${gitlabProject(repo)}/branches/${encodeURIComponent(branch)}`, { optional: true }))?.commit?.id
    : (await request(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, { optional: true }))?.sha
  if (!COMMIT.test(commit ?? '')) throw new Error(`Can't find branch ${branch} in ${repo} (it must be public)`)
  return commit
}

/** URL of a file at a commit */
export function fileUrl(host, repo, commit, path) {
  return host === 'gitlab'
    ? `${gitlabProject(repo)}/files/${encodeURIComponent(path)}/raw?ref=${commit}`
    : `https://raw.githubusercontent.com/${repo}/${commit}/${path}`
}

/** @param {string|null} launchEnv contents of launch_env.sh */
export function parseAgnosVersion(launchEnv) {
  const version = launchEnv?.match(/^\s*export AGNOS_VERSION=["']?([^"'\s]+)["']?\s*$/m)?.[1]
  return /^\d+(\.\d+)*$/.test(version ?? '') ? version : null
}

/**
 * Find the AGNOS a fork branch uses: its version and full partition manifest, pinned to the branch's
 * current commit. agnos.json images replace the matching all-partitions.json entries, as for comma's builds.
 *
 * @param {ForkSource} source
 * @returns {Promise<Fork>}
 */
export async function resolveFork(source) {
  const { host, repo } = source
  const commit = await branchCommit(source)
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
    const images = partitions.map((image) => agnos.find((a) => a?.name === image?.name) ?? image)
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
