import { XzReadableStream } from 'xz-decompress'

const READ_CHUNK_SECTORS = 64

/**
 * @typedef {{ hash: string, url: string }} XblBuild
 * @typedef {Record<string, { size: number, stockUrl: string, variants: Record<string, XblBuild> }>} TrueBlackXbls
 *   keyed by stock xbl hash
 */

/**
 * Pick the bootloader to write over an installed one, staying within its family (stock image and its true black builds).
 *
 * @param {Record<number, string>} hashes SHA-256 of the start of the installed xbl partition, for each family size
 * @param {string|null} variant true black variant to install (config.trueBlackXbl variants), or null for stock
 * @param {TrueBlackXbls} xbls
 * @returns {(XblBuild & { current: string, size: number })|null} what to write (`current` is what's installed), or
 *   null if the installed xbl or the variant is not known
 */
export function planXbl(hashes, variant, xbls) {
  for (const [stock, family] of Object.entries(xbls)) {
    const current = hashes[family.size]
    if (current !== stock && !Object.values(family.variants).some((build) => build.hash === current)) continue
    if (!variant) return { hash: stock, url: family.stockUrl, current, size: family.size }
    const build = Object.hasOwn(family.variants, variant) ? family.variants[variant] : null
    return build ? { hash: build.hash, url: build.url, current, size: family.size } : null
  }
  return null
}

/**
 * @param {ArrayBuffer|Uint8Array} data
 * @returns {Promise<string>}
 */
export async function sha256Hex(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Download an xz-compressed image and check its unpacked SHA-256.
 *
 * @param {string} url
 * @param {string} hash
 * @returns {Promise<Uint8Array>}
 */
export async function fetchVerifiedImage(url, hash) {
  const response = await fetch(url, { mode: 'cors' })
  if (!response.ok) throw new Error(`Downloading ${url} failed: HTTP ${response.status}`)
  const data = new Uint8Array(await new Response(new XzReadableStream(response.body)).arrayBuffer())
  if (await sha256Hex(data) !== hash) throw new Error(`${url} does not match its expected hash`)
  return data
}

/**
 * Read the first `size` bytes of a partition.
 *
 * @param {import('@commaai/qdl').qdlDevice} device
 * @param {string} name
 * @param {number} size
 * @returns {Promise<Uint8Array>}
 */
export async function readPartition(device, name, size) {
  const [found, lun, partition, gpt] = await device.detectPartition(name)
  if (!found) throw new Error(`Can't find partition ${name}`)
  const sectors = Math.ceil(size / gpt.sectorSize)
  if (sectors > Number(partition.sectors)) throw new Error(`Partition ${name} is smaller than ${size} bytes`)
  const out = new Uint8Array(sectors * gpt.sectorSize)
  for (let sector = 0; sector < sectors; sector += READ_CHUNK_SECTORS) {
    const count = Math.min(READ_CHUNK_SECTORS, sectors - sector)
    const chunk = await device.firehose.cmdReadBuffer(lun, partition.start + BigInt(sector), count)
    out.set(chunk.subarray(0, count * gpt.sectorSize), sector * gpt.sectorSize)
  }
  return out.subarray(0, size)
}
