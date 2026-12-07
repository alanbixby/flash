import { XzReadableStream } from 'xz-decompress'

const READ_CHUNK_SECTORS = 64

/**
 * FE05:05 (OVSSDEF) pulse counts the custom voltage option offers (variants `o03` to `o23`, derived from templates
 * built by scripts/patch-true-black-xbl.py --ovss 14 --template). The panel sends that many SWIRE pulses at power-up and the IBB sets ELVSS to
 * -5.4 V plus 0.1 V per pulse after the first; comma's fix (00) sends none, leaving the IBB at its -4.0 V default.
 */
export const OVSS_PULSES = Array.from({ length: 0x23 - 0x03 + 1 }, (_, i) => 0x03 + i) // -5.2 V to -2.0 V, the panel's ELVSS range
export const DEFAULT_OVSS = 0x14 // -3.5 V
export const RECOMMENDED_OVSS = [0x0f, 0x14] // -4.0 V (comma's voltage) to -3.5 V: the range tested by eye and camera

/** @param {number} pulses */
export const ovssVariant = (pulses) => `o${pulses.toString(16).padStart(2, '0')}`

/** ELVSS in volts for a pulse count, e.g. 0x14 -> -3.5 @param {number} pulses */
export const ovssVolts = (pulses) => Math.round((-5.4 + 0.1 * (pulses - 1)) * 10) / 10

/** The pulse count of an `oXX` variant, or null for any other variant @param {string|null} variant */
export function variantOvss(variant) {
  const pulses = /^o[0-9a-f]{2}$/.test(variant ?? '') ? parseInt(variant.slice(1), 16) : NaN
  return OVSS_PULSES.includes(pulses) ? pulses : null
}

/**
 * @typedef {{ hash: string, url: string, template?: XblTemplate }} XblBuild
 * @typedef {{ hash: string, url: string, digitsAt: number, crcAt: number, segment: [number, number], segmentHashAt: number,
 *   crc: number, digits: string }} XblTemplate how to derive a build from a template image (see deriveXbl)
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
    return build ? { ...build, current, size: family.size } : null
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

/**
 * Derive a custom voltage build from its family's template (scripts/patch-true-black-xbl.py --template): write the
 * value's two hex digits (alone in a stored deflate block), the volume's gzip CRC-32, and the segment's SHA-256 in the
 * MBN hash table. The result must match the build's own hash, which the script computed the same way after checking
 * that it unpacks to the template's volume with only the digits changed.
 *
 * @param {Uint8Array} template the template image, already checked against `build.template.hash`
 * @param {XblBuild} build
 * @returns {Promise<Uint8Array>}
 */
export async function deriveXbl(template, build) {
  const t = build.template
  if (!/^[0-9A-F]{2}$/.test(t.digits)) throw new Error('bad template digits')
  const out = template.slice()
  out.set(Array.from(t.digits, (c) => c.charCodeAt(0)), t.digitsAt)
  new DataView(out.buffer).setUint32(t.crcAt, t.crc >>> 0, true)
  const [offset, size] = t.segment
  out.set(new Uint8Array(await crypto.subtle.digest('SHA-256', out.subarray(offset, offset + size))), t.segmentHashAt)
  if (await sha256Hex(out) !== build.hash) throw new Error('the derived xbl does not match its expected hash')
  return out
}

/**
 * Download a true black build and check it: the image itself, or for a derived build its template, then derive it.
 *
 * @param {XblBuild} build
 * @returns {Promise<Uint8Array>}
 */
export async function fetchXblBuild(build) {
  if (!build.template) return fetchVerifiedImage(build.url, build.hash)
  return deriveXbl(await fetchVerifiedImage(build.template.url, build.template.hash), build)
}
