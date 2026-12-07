import { qdlDevice } from '@commaai/qdl'
import { usbClass } from '@commaai/qdl/usblib'

import { getManifest, ManifestImage, withTrueBlackXbl } from './manifest'
import { isKnownBootChain } from './fork'
import { deriveXbl, fetchXblBuild, ovssVolts, planXbl, readPartition, sha256Hex, variantOvss } from './true-black'
import { bootImageLength, bootPatchMark, patchBootImage } from './boot-patch'
import config from '../config'
import catalog from '../agnos-catalog.json'
import { createSteps, withProgress } from './progress'
import { compareVersions } from './version'

// Fast mode for development - skips flashing system partition (the slowest)
// Enable with ?fast=1 in URL
const FAST_MODE = new URLSearchParams(window.location.search).has('fast')
if (FAST_MODE) {
  console.warn('[Flash] FAST MODE ENABLED - skipping system partition')
}

export const StepCode = {
  INITIALIZING: 0,
  READY: 1,
  DEVICE_PICKER: 2,
  CONNECTING: 3,
  REPAIR_PARTITION_TABLES: 4,
  ERASE_DEVICE: 5,
  FLASH_SYSTEM: 6,
  FINALIZING: 7,
  DONE: 8,
}

// Device types for the picker
export const DeviceType = {
  COMMA_3: 'comma3',  // comma 3 or 3X
  COMMA_4: 'comma4',  // comma four
}

// For messages about the kernel patch
const FIX_NAMES = { comma: "comma's fix", bxb: 'panel bit fix' }
const fixName = (fix) => FIX_NAMES[fix] ?? (variantOvss(fix) ? `${ovssVolts(variantOvss(fix)).toFixed(1)} V setting` : fix)

export const ErrorCode = {
  UNKNOWN: -1,
  NONE: 0,
  REQUIREMENTS_NOT_MET: 1,
  STORAGE_SPACE: 2,
  UNRECOGNIZED_DEVICE: 3,
  LOST_CONNECTION: 4,
  REPAIR_PARTITION_TABLES_FAILED: 5,
  ERASE_FAILED: 6,
  FLASH_SYSTEM_FAILED: 7,
  FINALIZING_FAILED: 8,
  INCOMPATIBLE_VERSION: 9,
  WRONG_DEVICE: 10,
  TRUE_BLACK_UNAVAILABLE: 11,
  FORK_BOOT_CHAIN: 12,
  BOOT_PATCH_UNAVAILABLE: 13,
  BOOT_WRITE_FAILED: 14,
}

// Device types reported over QDL
const DEVICE_NAMES = {
  32: 'tici', // comma three
  33: 'tizi', // comma 3X
  34: 'mici', // comma four
}

// Devices covered by each option in the device picker
export const PICKER_DEVICES = {
  [DeviceType.COMMA_3]: ['tici', 'tizi'],
  [DeviceType.COMMA_4]: ['mici'],
}

// Every older AGNOS version that can be flashed, newest first: openpilot releases (config.js) plus the
// nightly builds between them (agnos-catalog.json, kept current by scripts/update-agnos-catalog.mjs)
const AGNOS_VERSIONS = [
  ...config.agnosVersions.map((release) => ({ ...release, source: `openpilot ${release.openpilot}` })),
  ...catalog.nightly
    .filter((build) => !config.agnosVersions.some((release) => release.version === build.version))
    .map((build) => ({ ...build, source: `nightly, ${monthYear(build.date)}`, nightly: true })),
].sort((a, b) => compareVersions(b.version, a.version))

/** @param {string} date YYYY-MM-DD */
function monthYear(date) {
  return new Date(date).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/**
 * Older AGNOS versions that can be flashed onto the device chosen in the device picker, newest first:
 * openpilot releases and versions a tracked fork branch uses, plus every other nightly build if `all`.
 *
 * @param {string} deviceType one of {@link DeviceType}
 * @param {boolean} [all] also list nightly builds that no tracked branch uses
 * @returns {{ version: string, label: string, group: string|null }[]}
 */
export function getAgnosVersions(deviceType, all = false) {
  const devices = PICKER_DEVICES[deviceType] ?? []
  return AGNOS_VERSIONS
    .filter((entry) => entry.devices.some((device) => devices.includes(device)))
    .flatMap((entry) => {
      // Tracked branches on this version, by fork: "sunnypilot staging, dev"
      const usedBy = new Map()
      for (const branch of catalog.branches) {
        if (branch.version !== entry.version) continue
        if (!branch.devices.some((device) => devices.includes(device) && entry.devices.includes(device))) continue
        usedBy.set(branch.fork, (usedBy.get(branch.fork) ?? new Set()).add(branch.name))
      }
      if (entry.nightly && !usedBy.size && !all) return []
      const forks = [...usedBy].map(([fork, names]) => `${fork} ${[...names].join(', ')}`).join(' · ')
      return [{
        version: entry.version,
        label: `${entry.version} (${entry.source})${forks ? ` · ${forks}` : ''}`,
        // comma three and comma 3X share a picker option, but newer versions dropped comma three
        group: deviceType === DeviceType.COMMA_3 ? (entry.devices.includes('tici') ? 'comma 3X and comma three' : 'comma 3X only') : null,
      }]
    })
}

/**
 * @param {number|string} deviceType device type reported over QDL
 * @param {string|null} [agnosVersion] AGNOS version to flash, or null for the latest release
 * @returns {string|null} manifest URL, or null if the device does not support this AGNOS version
 */
export function getManifestUrl(deviceType, agnosVersion = null) {
  const device = DEVICE_NAMES[deviceType]
  if (!device) throw new Error(`Unknown device type ${deviceType}`)
  if (!agnosVersion) return config.manifests[`release_${device}`]
  const entry = AGNOS_VERSIONS.find((e) => e.version === agnosVersion)
  return entry?.devices.includes(device) ? entry.manifest : null
}

/**
 * @param {any} storageInfo
 * @returns {string|null}
 */
export function checkCompatibleDevice(storageInfo) {
  // Should be the same for all comma 3/3X
  if (storageInfo.block_size !== 4096 || storageInfo.page_size !== 4096 ||
    storageInfo.num_physical !== 6 || storageInfo.mem_type !== 'UFS') {
    throw new Error('UFS chip parameters mismatch')
  }

  // comma three
  // userdata start 6159400 size 7986131
  if (storageInfo.prod_name === 'H28S7Q302BMR' && storageInfo.manufacturer_id === 429 &&
    storageInfo.total_blocks === 14145536) {
    return 'userdata_30'
  }
  if (storageInfo.prod_name === 'H28U74301AMR' && storageInfo.manufacturer_id === 429 &&
    storageInfo.total_blocks === 14145536) {
    return 'userdata_30'
  }
  if (/64GB-UFS-MT( +)8QSP/.test(storageInfo.prod_name) && storageInfo.manufacturer_id === 300 &&
    storageInfo.total_blocks === 14143488) {
    return 'userdata_30'
  }

  // comma 3X + comma four
  const isSandisk128Gb = /^SDINDDH4-128G(?: +\d+)?$/.test(storageInfo.prod_name)
  // userdata start 6159400 size 23446483
  if (isSandisk128Gb && storageInfo.manufacturer_id === 325 &&
    storageInfo.total_blocks === 29605888) {
    return 'userdata_89'
  }
  // unknown userdata sectors
  if (isSandisk128Gb && storageInfo.manufacturer_id === 325 &&
    storageInfo.total_blocks === 29775872) {
    return 'userdata_90'
  }
  // Samsung 128GB, userdata start 6159400 size 23606227
  if (storageInfo.prod_name.startsWith('KLUDG4U1EA-B0C1') && storageInfo.manufacturer_id === 462 &&
    storageInfo.total_blocks === 29765632) {
    return 'userdata_90'
  }

  throw new Error('Could not identify UFS chip')
}

/**
 * @template T
 * @callback ChangeCallback
 * @param {T} value
 * @returns {void}
 */

/**
 * @typedef {object} FlashManagerCallbacks
 * @property {ChangeCallback<number>} [onStepChange]
 * @property {ChangeCallback<string>} [onMessageChange]
 * @property {ChangeCallback<number>} [onProgressChange]
 * @property {ChangeCallback<number>} [onErrorChange]
 * @property {ChangeCallback<boolean>} [onConnectionChange]
 * @property {ChangeCallback<string>} [onSerialChange]
 * @property {ChangeCallback<string[]>} [onNoticesChange] things a finished flash left undone, for the done screen
 */

export class FlashManager {
  /** @type {string} */
  #userdataImage

  /**
   * @param {string} manifestUrl
   * @param {ArrayBuffer} programmer
   * @param {FlashManagerCallbacks} callbacks
   */
  constructor(programmer, callbacks = {}) {
    this.manifestUrl = null
    this.callbacks = callbacks
    /** @type {string[]} */
    this.notices = []
    this.device = new qdlDevice(programmer)
    /** @type {import('./image').ImageManager|null} */
    this.imageManager = null
    /** @type {ManifestImage[]|null} */
    this.manifest = null
    this.step = StepCode.INITIALIZING
    this.error = ErrorCode.NONE
  }

  /** @param {number} step */
  #setStep(step) {
    this.step = step
    this.callbacks.onStepChange?.(step)
  }

  /** @param {string} message */
  #setMessage(message) {
    if (message) console.info('[Flash]', message)
    this.callbacks.onMessageChange?.(message)
  }

  /** @param {number} progress */
  #setProgress(progress) {
    this.callbacks.onProgressChange?.(progress)
  }

  /** @param {number} error */
  #setError(error) {
    this.error = error
    this.callbacks.onErrorChange?.(error)
    this.#setProgress(-1)

    if (error !== ErrorCode.NONE) {
      console.debug('[Flash] error', error)
    }
  }

  /** @param {boolean} connected */
  #setConnected(connected) {
    this.callbacks.onConnectionChange?.(connected)
  }

  /** @param {string[]} notices */
  #setNotices(notices) {
    this.notices = notices
    this.callbacks.onNoticesChange?.(notices)
  }

  /** @param {string} serial */
  #setSerial(serial) {
    this.callbacks.onSerialChange?.(serial)
  }

  /** @returns {boolean} */
  #checkRequirements() {
    if (typeof navigator.usb === 'undefined') {
      console.error('[Flash] WebUSB not supported')
      this.#setError(ErrorCode.REQUIREMENTS_NOT_MET)
      return false
    }
    if (typeof Worker === 'undefined') {
      console.error('[Flash] Web Workers not supported')
      this.#setError(ErrorCode.REQUIREMENTS_NOT_MET)
      return false
    }
    if (typeof Storage === 'undefined') {
      console.error('[Flash] Storage API not supported')
      this.#setError(ErrorCode.REQUIREMENTS_NOT_MET)
      return false
    }
    return true
  }

  /** @param {import('./image').ImageManager} imageManager */
  async initialize(imageManager) {
    this.imageManager = imageManager
    this.#setProgress(-1)
    this.#setMessage('')

    if (!this.#checkRequirements()) {
      return
    }

    try {
      await this.imageManager.init()
    } catch (err) {
      console.error('[Flash] Failed to initialize image worker')
      console.error(err)
      const message = err?.message || String(err)
      if (message.startsWith('Not enough storage')) {
        this.#setError(ErrorCode.STORAGE_SPACE)
        this.#setMessage(message)
      } else {
        this.#setError(ErrorCode.UNKNOWN)
      }
      return
    }

    this.#setStep(StepCode.READY)
  }

  /**
   * @param {string} selectedDevice one of {@link DeviceType}
   * @param {string|null} agnosVersion
   * @param {string|null} trueBlack true black variant for the comma four bootloader (config.trueBlackXbl), or null
   * @param {boolean} bootloaderOnly only rewrite the comma four bootloader, keeping everything else
   * @param {import('./fork').Fork|null} fork flash the AGNOS this fork branch uses instead of agnosVersion
   */
  async #connect(selectedDevice, agnosVersion, trueBlack, bootloaderOnly, fork) {
    this.#setStep(StepCode.CONNECTING)
    this.#setProgress(-1)

    let usb
    try {
      usb = new usbClass()
    } catch (err) {
      console.error('[Flash] Connection lost', err)
      this.#setStep(StepCode.READY)
      this.#setConnected(false)
      return
    }

    try {
      await this.device.connect(usb)
    } catch (err) {
      // User cancelled the WebUSB dialog or no device was selected - not an error
      if (err.name === 'NotFoundError') {
        console.info('[Flash] No device selected')
        this.#setStep(StepCode.READY)
        return
      }
      console.error('[Flash] Connection error', err)
      this.#setError(ErrorCode.LOST_CONNECTION)
      this.#setConnected(false)
      return
    }

    console.info('[Flash] Connected')
    this.#setConnected(true)

    try {
      const deviceType = await this.device.getDeviceType()
      this.manifestUrl = fork ? fork.manifestUrl : getManifestUrl(deviceType, agnosVersion)
      if (!PICKER_DEVICES[selectedDevice]?.includes(DEVICE_NAMES[deviceType])) {
        console.error(`[Flash] Device type ${deviceType} is not the selected ${selectedDevice}`)
        this.#setError(ErrorCode.WRONG_DEVICE)
        return
      }
      if (bootloaderOnly) {
        if (DEVICE_NAMES[deviceType] !== 'mici') {
          this.#setError(ErrorCode.WRONG_DEVICE)
          return
        }
      } else if (!this.manifestUrl) {
        console.error(`[Flash] AGNOS ${agnosVersion} is not available for device type ${deviceType}`)
        this.#setError(ErrorCode.INCOMPATIBLE_VERSION)
        return
      }
      if (!bootloaderOnly) {
        console.info('[Flash] Using manifest', this.manifestUrl)

        try {
          this.manifest = fork ? fork.images.map((image) => new ManifestImage(image)) : await getManifest(this.manifestUrl)
          if (this.manifest.length === 0) {
            throw new Error('Manifest is empty')
          }
        } catch (err) {
          console.error('[Flash] Failed to fetch manifest')
          console.error(err)
          this.#setConnected(false)
          this.#setError(ErrorCode.UNKNOWN)
          return
        }
        console.info('[Flash] Loaded manifest', this.manifest)

        // A fork's AGNOS must boot with a boot chain comma shipped for this device
        if (fork && !isKnownBootChain(this.manifest, DEVICE_NAMES[deviceType])) {
          console.error(`[Flash] ${fork.repo}@${fork.branch}: boot chain is not one comma shipped for ${DEVICE_NAMES[deviceType]}`)
          this.#setConnected(false)
          this.#setError(ErrorCode.FORK_BOOT_CHAIN)
          return
        }

        if (trueBlack) {
          const patched = DEVICE_NAMES[deviceType] === 'mici' ? withTrueBlackXbl(this.manifest, config.trueBlackXbl, trueBlack) : null
          if (!patched) {
            console.error('[Flash] No true black bootloader for this AGNOS version')
            this.#setConnected(false)
            this.#setError(ErrorCode.TRUE_BLACK_UNAVAILABLE)
            return
          }
          this.manifest = patched
          console.info('[Flash] Using the true black bootloader', trueBlack, patched.find((image) => image.name === 'xbl').hash)
        }
      }

    } catch (err) {
      console.error('[Flash] Connection lost', err)
      this.#setError(ErrorCode.LOST_CONNECTION)
      this.#setConnected(false)
      return
    }

    let storageInfo
    try {
      storageInfo = await this.device.getStorageInfo()
    } catch (err) {
      console.error('[Flash] Connection lost', err)
      this.#setError(ErrorCode.LOST_CONNECTION)
      this.#setConnected(false)
      return
    }

    try {
      this.#userdataImage = checkCompatibleDevice(storageInfo)
    } catch (e) {
      console.error('[Flash] Could not identify device:', e)
      console.error(storageInfo)
      this.#setError(ErrorCode.UNRECOGNIZED_DEVICE)
      return
    }

    const serialNum = Number(storageInfo.serial_num).toString(16).padStart(8, '0')
    console.info('[Flash] Device info', { serialNum, storageInfo, userdataImage: this.#userdataImage })
    this.#setSerial(serialNum)

    // Make sure the manifest can flash this device's storage before anything is written
    if (!bootloaderOnly && !this.manifest.some((image) => !image.gpt && image.name === this.#userdataImage)) {
      console.error(`[Flash] Manifest has no userdata image "${this.#userdataImage}"`)
      this.#setError(ErrorCode.INCOMPATIBLE_VERSION)
    }
  }

  async #repairPartitionTables() {
    this.#setStep(StepCode.REPAIR_PARTITION_TABLES)
    this.#setProgress(0)

    // TODO: check that we have an image for each LUN (storageInfo.num_physical)
    const gptImages = this.manifest.filter((image) => !!image.gpt)
    if (gptImages.length === 0) {
      console.error('[Flash] No GPT images found')
      this.#setError(ErrorCode.REPAIR_PARTITION_TABLES_FAILED)
      return
    }

    try {
      for await (const [image, onProgress] of withProgress(gptImages, this.#setProgress.bind(this))) {
        // TODO: track repair progress
        const [onDownload, onRepair] = createSteps([2, 1], onProgress)

        // Download GPT image
        await this.imageManager.downloadImage(image, onDownload)
        const blob = await this.imageManager.getImage(image);

        // Recreate main and backup GPT for this LUN
        if (!await this.device.repairGpt(image.gpt.lun, blob)) {
          throw new Error(`Repairing LUN ${image.gpt.lun} failed`)
        }
        onRepair(1.0)
      }
    } catch (err) {
      console.error('[Flash] An error occurred while repairing partition tables')
      console.error(err)
      this.#setError(ErrorCode.REPAIR_PARTITION_TABLES_FAILED)
    }
  }

  async #eraseDevice() {
    this.#setStep(StepCode.ERASE_DEVICE)
    this.#setProgress(-1)

    // TODO: use storageInfo.num_physical
    const luns = Array.from({ length: 6 }).map((_, i) => i)

    const [found, persistLun, partition] = await this.device.detectPartition('persist')
    if (!found || luns.indexOf(persistLun) < 0) {
      console.error('[Flash] Could not find "persist" partition', { found, persistLun, partition })
      this.#setError(ErrorCode.ERASE_FAILED)
      return
    }
    if (persistLun !== 0 || partition.start !== 8n || partition.sectors !== 8192n) {
      console.error('[Flash] Partition "persist" does not have expected properties', { found, persistLun, partition })
      this.#setError(ErrorCode.ERASE_FAILED)
      return
    }
    console.info(`[Flash] "persist" partition located in LUN ${persistLun}`)

    try {
      // Erase each LUN, avoid erasing critical partitions and persist
      const critical = ['mbr', 'gpt']
      for (const lun of luns) {
        const preserve = [...critical]
        if (lun === persistLun) preserve.push('persist')
        console.info(`[Flash] Erasing LUN ${lun} while preserving ${preserve.map((part) => `"${part}"`).join(', ')} partitions`)
        if (!await this.device.eraseLun(lun, preserve)) {
          throw new Error(`Erasing LUN ${lun} failed`)
        }
      }
    } catch (err) {
      console.error('[Flash] An error occurred while erasing device')
      console.error(err)
      this.#setError(ErrorCode.ERASE_FAILED)
    }
  }

  async #flashSystem() {
    this.#setStep(StepCode.FLASH_SYSTEM)
    this.#setProgress(0)

    // Exclude GPT images and persist image, and pick correct userdata image to flash
    let systemImages = this.manifest
      .filter((image) => !image.gpt && image.name !== 'persist')
      .filter((image) => !image.name.startsWith('userdata_') || image.name === this.#userdataImage)

    // In fast mode, skip the system partition (slowest to flash)
    if (FAST_MODE) {
      systemImages = systemImages.filter((image) => image.name !== 'system')
      console.info('[Flash] Fast mode: skipping system partition')
    }

    try {
      for await (const image of systemImages) {
        const [onDownload, onFlash] = createSteps([1, image.hasAB ? 2 : 1], this.#setProgress.bind(this))

        this.#setMessage(`Downloading ${image.name}`)
        await this.imageManager.downloadImage(image, onDownload)
        let blob = await this.imageManager.getImage(image)
        if (image.xblTemplate) {
          // A custom voltage xbl: the download is its template; check that, then derive the build (checked below too)
          this.#setMessage(`Verifying ${image.name}`)
          const template = new Uint8Array(await blob.arrayBuffer())
          if (await sha256Hex(template) !== image.xblTemplate.template.hash) throw new Error(`${image.name} template does not match its expected hash`)
          blob = new Blob([await deriveXbl(template, image.xblTemplate)])
        }
        if (image.verifySha256) {
          this.#setMessage(`Verifying ${image.name}`)
          if (await sha256Hex(await blob.arrayBuffer()) !== image.verifySha256) throw new Error(`${image.name} does not match its expected hash`)
        }
        onDownload(1.0)

        // Flash image to each slot
        const slots = image.hasAB ? ['_a', '_b'] : ['']
        for (const [slot, onSlotProgress] of withProgress(slots, onFlash)) {
          // NOTE: userdata image name does not match partition name
          const partitionName = `${image.name.startsWith('userdata_') ? 'userdata' : image.name}${slot}`

          this.#setMessage(`Flashing ${partitionName}`)
          if (!await this.device.flashBlob(partitionName, blob, (progress) => onSlotProgress(progress / image.size), false)) {
            throw new Error(`Flashing partition "${partitionName}" failed`)
          }
          onSlotProgress(1.0)
        }
      }
    } catch (err) {
      console.error('[Flash] An error occurred while flashing system')
      console.error(err)
      this.#setError(ErrorCode.FLASH_SYSTEM_FAILED)
    }
  }

  /**
   * Rewrite only the comma four bootloader (xbl_a and xbl_b), with or without true black. Nothing else is written,
   * no partition is erased and the active slot is unchanged. Both slots are read and identified before any write.
   *
   * With `patchKernel`, also adds the variant's panel write to the kernel in both installed boot images
   * (boot-patch.js), so it survives the screen turning off; with true black off, removes a write an earlier run added
   * (only from boot images whose header records one). Both boot slots must take the change, or nothing is written.
   *
   * @param {string|null} trueBlack variant, or null for stock
   * @param {boolean} patchKernel
   */
  async #flashBootloaderOnly(trueBlack, patchKernel) {
    this.#setStep(StepCode.FLASH_SYSTEM)
    this.#setProgress(-1)
    const slots = ['xbl_a', 'xbl_b']
    let bootTorn = false // a boot write failed and the original couldn't be written back
    const notices = [] // boot images the kernel patch left as they are, for the done screen
    try {
      const sizes = [...new Set(Object.values(config.trueBlackXbl).map((family) => family.size))]
      const plans = []
      for (const name of slots) {
        this.#setMessage(`Reading ${name}`)
        const data = await readPartition(this.device, name, Math.max(...sizes))
        const hashes = Object.fromEntries(await Promise.all(sizes.map(async (size) => [size, await sha256Hex(data.subarray(0, size))])))
        const plan = planXbl(hashes, trueBlack, config.trueBlackXbl)
        console.info('[Flash]', name, plan ? `${plan.current} -> ${plan.hash}` : '(unknown)')
        if (!plan) {
          this.#setError(ErrorCode.TRUE_BLACK_UNAVAILABLE)
          return
        }
        plans.push({ name, ...plan })
      }

      // Boot images: read and patch in memory before anything is written. The kernel ends up with this run's choice:
      // the variant with patchKernel, otherwise no panel write of ours (an earlier run's is removed; images without
      // our mark, such as stock or a fork's own kernel, are left alone). The kernel patch is an extra: a boot image
      // it can't handle is left as it is and the done screen says so. One that records an earlier patch of ours but
      // doesn't check out (an interrupted write) stops the run before any write (BOOT_PATCH_UNAVAILABLE), since it
      // needs a full flash. A read error stops it too (FLASH_SYSTEM_FAILED, from the outer catch).
      const bootVariant = patchKernel ? trueBlack : null
      const boots = []
      let ours = false
      const cantPatch = (name, err) => {
        console.error('[Flash]', name, err?.message ?? err)
        if (ours) {
          this.#setError(ErrorCode.BOOT_PATCH_UNAVAILABLE)
          return true
        }
        notices.push(`${name} was left as it is: ${String(err?.message ?? err).replace(/^Boot image: /, '')}.`)
        return false
      }
      for (const name of ['boot_a', 'boot_b']) {
        this.#setMessage(`Reading ${name}`)
        const header = await readPartition(this.device, name, 4096)
        let length
        try {
          ours = true // an unreadable mark of ours counts as ours
          ours = Boolean(bootPatchMark(header))
          if (!bootVariant && !ours) continue
          length = bootImageLength(header)
        } catch (err) {
          if (cantPatch(name, err)) return
          continue
        }
        // Whole 4096-byte sectors (the image ends with a 2048-byte signature block); the bytes after the image are
        // written back unchanged, so Firehose's zero-filling of a partial last sector can't touch them
        const original = await readPartition(this.device, name, Math.ceil(length / 4096) * 4096)
        try {
          const current = original.subarray(0, length)
          const result = await patchBootImage(current, bootVariant)
          console.info('[Flash]', name, result.state || 'unchanged')
          if (result.image !== current) {
            const image = original.slice()
            image.set(result.image)
            boots.push({ name, original, image, hash: await sha256Hex(image) })
          } else if (bootVariant && result.state.startsWith('kernel already has')) {
            // Already has the chosen fix: nothing to say. Has the other one: it keeps that (one fix per kernel)
            const fix = result.state.split(' ').pop()
            if (fix !== bootVariant) notices.push(`${name} keeps the ${fixName(fix)} its kernel already has built in (one fix per kernel).`)
          }
        } catch (err) {
          if (cantPatch(name, err)) return
        }
      }

      const images = new Map()
      for (const plan of plans.filter((p) => p.current !== p.hash)) {
        if (images.has(plan.hash)) continue
        this.#setMessage('Downloading xbl')
        images.set(plan.hash, await fetchXblBuild(plan))
      }

      for (const [i, { name, current, hash, size }] of plans.entries()) {
        if (current === hash) {
          console.info('[Flash]', name, 'already up to date')
          continue
        }
        this.#setMessage(`Flashing ${name}`)
        const data = images.get(hash)
        if (!await this.device.flashBlob(name, new Blob([data]), (p) => this.#setProgress((i + p / data.length) / plans.length), false)) {
          throw new Error(`Flashing partition "${name}" failed`)
        }
        this.#setMessage(`Checking ${name}`)
        if (await sha256Hex(await readPartition(this.device, name, size)) !== hash) {
          throw new Error(`${name} does not read back as written`)
        }
      }

      // If a boot write fails, try to put the original back before giving up
      this.#setProgress(-1)
      for (const { name, original, image, hash } of boots) {
        this.#setMessage(`Flashing ${name}`)
        let written = false
        try {
          written = await this.#writeBootImage(name, image) && await sha256Hex(await readPartition(this.device, name, image.length)) === hash
        } catch (err) {
          console.error('[Flash]', name, err)
        }
        if (!written) {
          console.error('[Flash]', name, 'write failed; restoring the original')
          this.#setMessage(`Restoring ${name}`)
          let restored = false
          try {
            restored = await this.#writeBootImage(name, original) &&
              await sha256Hex(await readPartition(this.device, name, original.length)) === await sha256Hex(original)
          } catch (err) {
            console.error('[Flash]', name, err)
          }
          if (!restored) bootTorn = true
          throw new Error(`Flashing partition "${name}" failed${restored ? ' (original restored)' : ' and restoring the original failed'}`)
        }
      }
    } catch (err) {
      console.error('[Flash] An error occurred while flashing the bootloader')
      console.error(err)
      this.#setError(bootTorn ? ErrorCode.BOOT_WRITE_FAILED : ErrorCode.FLASH_SYSTEM_FAILED)
      return
    }

    this.#setNotices(notices)
    this.#setStep(StepCode.FINALIZING)
    this.#setMessage('Rebooting')
    try {
      await this.device.reset()
    } catch (err) {
      // Everything is written and checked; the device just didn't take the reboot command
      console.warn('[Flash] Reboot failed; unplug the device to restart it', err)
    }
    this.#setConnected(false)
    this.#setStep(StepCode.DONE)
  }

  /**
   * Write a boot image (whole sectors) so an interrupted write is never mistaken for an unpatched image: a header
   * that records a patch goes first, a header that doesn't goes last. Either way, while the body is part old and
   * part new, the header on the device records a patch, so the next run verifies the whole image and refuses it.
   *
   * @param {string} name boot_a or boot_b
   * @param {Uint8Array} image
   * @returns {Promise<boolean>}
   */
  async #writeBootImage(name, image) {
    const [found, lun, partition, gpt] = await this.device.detectPartition(name)
    if (!found || gpt.sectorSize !== 4096 || image.length % 4096 || image.length / 4096 > Number(partition.sectors)) {
      throw new Error(`Unexpected ${name} layout`)
    }
    const program = (sector, data) => this.device.firehose.cmdProgram(lun, partition.start + BigInt(sector), new Blob([data]))
    const header = image.subarray(0, 4096)
    const body = image.subarray(4096)
    return bootPatchMark(header)
      ? await program(0, header) && await program(1, body)
      : await program(1, body) && await program(0, header)
  }

  async #finalize() {
    this.#setStep(StepCode.FINALIZING)
    this.#setProgress(-1)
    this.#setMessage('Finalizing...')

    // Set bootable LUN and update active partitions
    if (!await this.device.setActiveSlot('a')) {
      console.error('[Flash] Failed to update slot')
      this.#setError(ErrorCode.FINALIZING_FAILED)
    }

    // Reboot the device
    this.#setMessage('Rebooting')
    await this.device.reset()
    this.#setConnected(false)

    this.#setStep(StepCode.DONE)
  }

  /**
   * @param {string} selectedDevice device chosen in the device picker, one of {@link DeviceType}
   * @param {string|null} [agnosVersion] AGNOS version to flash, or null for the latest release
   * @param {string|null} [trueBlack] true black variant for the comma four bootloader (config.trueBlackXbl), or null
   * @param {boolean} [bootloaderOnly] only rewrite the comma four bootloader, keeping everything else on the device
   * @param {import('./fork').Fork|null} [fork] flash the AGNOS this fork branch uses (resolveFork) instead of agnosVersion
   * @param {boolean} [patchKernel] with bootloaderOnly and true black, also patch the installed kernel's panel init
   */
  async start(selectedDevice, agnosVersion = null, trueBlack = null, bootloaderOnly = false, fork = null, patchKernel = false) {
    if (this.step !== StepCode.READY) return
    await this.#connect(selectedDevice, agnosVersion, trueBlack, bootloaderOnly, bootloaderOnly ? null : fork)
    // Check if connection was cancelled (step went back to READY) or failed
    if (this.step === StepCode.READY || this.error !== ErrorCode.NONE) return
    if (bootloaderOnly) {
      await this.#flashBootloaderOnly(trueBlack, patchKernel)
      return
    }
    let start = performance.now()
    await this.#repairPartitionTables()
    console.info(`Repaired partition tables in ${((performance.now() - start) / 1000).toFixed(2)}s`)
    if (this.error !== ErrorCode.NONE) return
    start = performance.now()
    await this.#eraseDevice()
    console.info(`Erased device in ${((performance.now() - start) / 1000).toFixed(2)}s`)
    if (this.error !== ErrorCode.NONE) return
    start = performance.now()
    await this.#flashSystem()
    console.info(`Flashed system in ${((performance.now() - start) / 1000).toFixed(2)}s`)
    if (this.error !== ErrorCode.NONE) return
    start = performance.now()
    await this.#finalize()
    console.info(`Finalized in ${((performance.now() - start) / 1000).toFixed(2)}s`)
  }
}
