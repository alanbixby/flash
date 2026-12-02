import { XzReadableStream } from 'xz-decompress'

const READ_CHUNK_SECTORS = 64

/**
 * Pick the bootloader to write over an installed one, staying within its family (stock image and its true black build).
 *
 * @param {string} current SHA-256 of the installed xbl
 * @param {boolean} trueBlack whether to install the true black build (otherwise stock)
 * @param {Record<string, { hash: string, url: string, stockUrl: string }>} builds keyed by the stock xbl hash
 * @returns {{ hash: string, url: string }|null} what to write, or null if the installed xbl is not a known image
 */
export function planXbl(current, trueBlack, builds) {
  for (const [stock, build] of Object.entries(builds)) {
    if (current !== stock && current !== build.hash) continue
    return trueBlack ? { hash: build.hash, url: build.url } : { hash: stock, url: build.stockUrl }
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
