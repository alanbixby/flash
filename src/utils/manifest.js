/**
 * Represents a partition image defined in the AGNOS manifest.
 *
 * Image archives can be retrieved from {@link archiveUrl}.
 */
export class ManifestImage {
  /**
   * Image name
   * @type {string}
   */
  name
  /**
   * Partition name
   * @type {string}
   */
  partitionName

  /**
   * Size of the unpacked and unsparsified image in bytes
   * @type {number}
   */
  size
  /**
   * Whether the image is sparse
   * @type {boolean}
   */
  sparse
  /**
   * Whether there are multiple slots for this partition
   * @type {boolean}
   */
  hasAB
  /**
   * LUN and sector information for flashing this image
   * @type {{ lun: number; start_sector: number; num_sectors: number }|null}
   */
  gpt

  /**
   * Name of the image file
   * @type {string}
   */
  fileName
  /**
   * Name of the image archive file
   * @type {string}
   */
  archiveFileName
  /**
   * URL of the image archive
   * @type {string}
   */
  archiveUrl

  /**
   * Whether the image is compressed and should be unpacked
   * @type {boolean}
   */
  compressed

  /**
   * SHA-256 of the unpacked image, from the manifest
   * @type {string}
   */
  hash

  /**
   * When set, the unpacked image must have this SHA-256 before it is flashed
   * @type {string|null}
   */
  verifySha256 = null

  /**
   * For a custom voltage xbl: the build to derive from the downloaded template (see deriveXbl), or null
   * @type {import('./true-black').XblBuild|null}
   */
  xblTemplate = null

  constructor(json) {
    this.name = json.name
    this.partitionName = json.name.startsWith('userdata_') ? 'userdata' : json.name

    this.size = json.size
    this.sparse = json.sparse
    this.hasAB = json.has_ab
    this.gpt = 'gpt' in json ? json.gpt : null

    this.hash = json.hash_raw
    this.fileName = `${this.name}-${json.hash_raw}.img`
    this.archiveUrl = json.url
    this.archiveFileName = this.archiveUrl.split('/').pop()

    this.compressed = this.archiveFileName.endsWith('.xz')
  }
}

/**
 * @param {string} url
 * @returns {Promise<ManifestImage[]>}
 */
export async function getManifest(url) {
  const images = await fetch(url).then((response) => response.json())
  const agnos = await fetch(url.replace('all-partitions', 'agnos')).then((response) => response.json())
  return images.map((image) => new ManifestImage(agnos.find((a) => a.name === image.name) ?? image))
}

/**
 * Replace the stock comma four bootloader with its true black build.
 *
 * @param {ManifestImage[]} images
 * @param {import('./true-black').TrueBlackXbls} xbls patched xbl builds keyed by the stock xbl hash
 * @param {string} variant
 * @returns {ManifestImage[]|null} the manifest with the patched xbl, or null if there is no build for its xbl
 */
export function withTrueBlackXbl(images, xbls, variant) {
  const xbl = images.find((image) => image.name === 'xbl')
  const family = xbl && xbls[xbl.hash]
  const build = family && Object.hasOwn(family.variants, variant) ? family.variants[variant] : null
  if (!build) return null
  const download = build.template ?? build // a derived build downloads its template (see deriveXbl)
  const patched = Object.assign(Object.create(ManifestImage.prototype), xbl, {
    hash: build.hash,
    fileName: `xbl-${download.hash}.img`,
    archiveUrl: download.url,
    archiveFileName: download.url.split('/').pop(),
    compressed: download.url.endsWith('.xz'),
    verifySha256: build.hash,
    xblTemplate: build.template ? build : null,
  })
  return images.map((image) => (image === xbl ? patched : image))
}
