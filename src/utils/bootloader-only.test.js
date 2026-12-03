// The bootloader-only flow (FlashManager.#flashBootloaderOnly) against an in-memory comma four
import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { XzReadableStream } from 'xz-decompress'

import config from '../config'
import { bootPatchMark } from './boot-patch'
import { DeviceType, ErrorCode, FlashManager, StepCode } from './manager'
import { STOCK, fdt, bootImage, onCommands, signatureValid, stockImage } from './test-boot-image'

const SECTOR = 4096
const XBL_PART = 4 * 1024 * 1024
const BOOT_PART = 64 * 1024

const device = vi.hoisted(() => ({ parts: new Map(), writes: [], failReads: new Set(), failProgram: null }))

vi.mock('@commaai/qdl', () => ({
  qdlDevice: class {
    names = []
    async connect() {}
    async getDeviceType() { return 34 } // comma four
    async getStorageInfo() {
      return { block_size: 4096, page_size: 4096, num_physical: 6, mem_type: 'UFS', prod_name: 'SDINDDH4-128G', manufacturer_id: 325, total_blocks: 29605888, serial_num: 123 }
    }
    async detectPartition(name) {
      if (!device.parts.has(name)) return [false]
      if (!this.names.includes(name)) this.names.push(name)
      const start = BigInt(this.names.indexOf(name)) * 100000n
      return [true, 0, { start, sectors: BigInt(device.parts.get(name).length / SECTOR) }, { sectorSize: SECTOR }]
    }
    firehose = {
      cmdProgram: async (lun, start, blob) => {
        const name = this.names[Number(start / 100000n)]
        const data = new Uint8Array(await blob.arrayBuffer())
        if (device.failProgram?.(name, Number(start % 100000n))) return false
        const sectors = new Uint8Array(Math.ceil(data.length / SECTOR) * SECTOR) // Firehose zero-fills the last sector
        sectors.set(data)
        device.parts.get(name).set(sectors, Number(start % 100000n) * SECTOR)
        device.writes.push(`${name}@${start % 100000n}`)
        return true
      },
      cmdReadBuffer: async (lun, start, count) => {
        const name = this.names[Number(start / 100000n)]
        if (device.failReads.has(name)) throw new Error('Firehose read timed out')
        const offset = Number(start % 100000n) * SECTOR
        return device.parts.get(name).slice(offset, offset + count * SECTOR)
      },
    }
    async flashBlob(name, blob, onProgress, erase) {
      expect(erase).toBe(false)
      const data = new Uint8Array(await blob.arrayBuffer())
      if (name.startsWith('boot')) expect(data.length % SECTOR).toBe(0) // must not clip what follows
      const sectors = new Uint8Array(Math.ceil(data.length / SECTOR) * SECTOR) // Firehose zero-fills the last sector
      sectors.set(data)
      device.parts.get(name).set(sectors)
      device.writes.push(name)
      return true
    }
    async reset() {}
  },
}))
vi.mock('@commaai/qdl/usblib', () => ({ usbClass: class {} }))

const unxz = async (bytes) => new Uint8Array(await new Response(new XzReadableStream(new Response(bytes).body)).arrayBuffer())
const publicFile = (url) => readFileSync(join(process.cwd(), 'public', url))
const sha256 = async (data) => Buffer.from(await crypto.subtle.digest('SHA-256', data)).toString('hex')

const E8 = 'e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb'
const { comma: COMMA, bxb: BXB } = config.trueBlackXbl[E8].variants

function partition(size, content) {
  const part = new Uint8Array(size)
  part.set(content)
  return part
}

async function installed(xblHash) {
  return [await sha256(device.parts.get('xbl_a').subarray(0, config.trueBlackXbl[E8].size)) === xblHash,
    await sha256(device.parts.get('xbl_b').subarray(0, config.trueBlackXbl[E8].size)) === xblHash]
}

async function run(trueBlack, patchKernel) {
  const manager = new FlashManager(new ArrayBuffer(0), {})
  await manager.initialize({ init: async () => {} })
  device.writes = []
  await manager.start(DeviceType.COMMA_4, null, trueBlack, true, null, patchKernel)
  return manager
}

beforeEach(async () => {
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('Blob', NodeBlob) // jsdom's Blob has no arrayBuffer()
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true })
  vi.stubGlobal('fetch', async (url) => new Response(publicFile(url)))
  const bxb = await unxz(publicFile(BXB.url))
  const boot = await stockImage()
  device.failReads.clear()
  device.failProgram = null
  device.parts = new Map([
    ['xbl_a', partition(XBL_PART, bxb)],
    ['xbl_b', partition(XBL_PART, bxb)],
    ['boot_a', partition(BOOT_PART, boot).fill(0x77, boot.length)], // stale data after the image must survive
    ['boot_b', partition(BOOT_PART, boot).fill(0x77, boot.length)],
  ])
})

describe('bootloader only', () => {
  test('switches the bootloader variant and leaves the kernel alone without the kernel option', async () => {
    const before = device.parts.get('boot_a').slice()
    const manager = await run('comma', false)
    expect(manager.error).toBe(ErrorCode.NONE)
    expect(manager.step).toBe(StepCode.DONE)
    expect(await installed(COMMA.hash)).toEqual([true, true])
    expect(device.writes).toEqual(['xbl_a', 'xbl_b'])
    expect(device.parts.get('boot_a')).toEqual(before)
  })

  test('patches both kernels with the kernel option, and a later run without it removes the patch', async () => {
    const partitionBefore = device.parts.get('boot_a').slice()
    const stock = (await stockImage()) // the image at the start of the partition
    expect((await run('comma', true)).error).toBe(ErrorCode.NONE)
    // A header that records the patch goes first
    expect(device.writes).toEqual(['xbl_a', 'xbl_b', 'boot_a@0', 'boot_a@1', 'boot_b@0', 'boot_b@1'])
    for (const name of ['boot_a', 'boot_b']) {
      const boot = device.parts.get(name)
      expect(bootPatchMark(boot)).toBe('comma')
      expect(onCommands(boot.subarray(0, stock.length))).toEqual([[0x39, 1, 0, 0, 0x0a, 0, 2, 0x05, 0x00], [0x39, 1, 0, 0, 0x0a, 0, 2, 0x05, 0x00]])
      expect(await signatureValid(boot.subarray(0, stock.length))).toBe(true)
      expect(boot.subarray(stock.length)).toEqual(partitionBefore.subarray(stock.length)) // nothing after the image changed
    }

    // Switching to the other variant without the kernel option must not leave comma's write in the kernel
    expect((await run('bxb', false)).error).toBe(ErrorCode.NONE)
    expect(await installed(BXB.hash)).toEqual([true, true])
    // Removing it: the unmarked header goes last
    expect(device.writes).toEqual(['xbl_a', 'xbl_b', 'boot_a@1', 'boot_a@0', 'boot_b@1', 'boot_b@0'])
    expect(device.parts.get('boot_a')).toEqual(partitionBefore)
    expect(device.parts.get('boot_b')).toEqual(partitionBefore)
  })

  test('leaves a boot image it cannot patch as it is, finishes, and says so', async () => {
    device.parts.get('boot_b').fill(0) // erased slot
    const manager = await run('comma', true)
    expect(manager.error).toBe(ErrorCode.NONE)
    expect(manager.step).toBe(StepCode.DONE)
    expect(device.writes).toEqual(['xbl_a', 'xbl_b', 'boot_a@0', 'boot_a@1'])
    expect(await installed(COMMA.hash)).toEqual([true, true])
    expect(manager.notices).toEqual([expect.stringMatching(/^boot_b was left as it is: not an Android boot image/)])
  })

  test("leaves a kernel that already has the other variant's write and patches the other slot", async () => {
    const native = [...STOCK.slice(0, 9), 0x39, 1, 0, 0, 0x0a, 0, 2, 0x2a, 0x01, ...STOCK.slice(9)]
    const boot = await bootImage([fdt('comma mici', native)])
    device.parts.get('boot_a').set(boot)
    const before = device.parts.get('boot_a').slice()
    const manager = await run('comma', true)
    expect(manager.error).toBe(ErrorCode.NONE)
    expect(device.writes).toEqual(['xbl_a', 'xbl_b', 'boot_b@0', 'boot_b@1'])
    expect(device.parts.get('boot_a')).toEqual(before)
    expect(bootPatchMark(device.parts.get('boot_b'))).toBe('comma')
    expect(manager.notices).toEqual(['boot_a keeps the panel bit fix its kernel already has built in (one fix per kernel).'])
  })

  test('skips unpatched or unreadable-as-boot images when only removing, and stops on a read error', async () => {
    device.parts.get('boot_b').fill(0)
    expect((await run('comma', false)).error).toBe(ErrorCode.NONE)

    device.failReads.add('boot_a')
    const manager = await run('bxb', false)
    expect(manager.error).toBe(ErrorCode.FLASH_SYSTEM_FAILED)
    expect(device.writes).toEqual([])
  })

  test('an interrupted boot write leaves a header that makes the next run refuse, not skip', async () => {
    expect((await run('comma', true)).error).toBe(ErrorCode.NONE)
    // Removing the patch: the body write fails, the restore fails too (transport gone)
    device.failProgram = (name) => name === 'boot_a'
    expect((await run('comma', false)).error).toBe(ErrorCode.BOOT_WRITE_FAILED)
    expect(bootPatchMark(device.parts.get('boot_a'))).toBe('comma')

    // Now simulate the worst case: the body was half rewritten before the failure
    device.failProgram = null
    const boot = device.parts.get('boot_a')
    const stock = await stockImage()
    expect(boot.subarray(8192, 12288)).not.toEqual(stock.subarray(8192, 12288)) // the sector with the device trees
    boot.set(stock.subarray(8192, 12288), 8192) // back to stock, header still marked
    const retry = await run('comma', false)
    expect(retry.error).toBe(ErrorCode.BOOT_PATCH_UNAVAILABLE)
    expect(device.writes).toEqual([])
  })

  test('restores the original when a boot write throws', async () => {
    const before = device.parts.get('boot_a').slice()
    let calls = 0
    device.failProgram = (name) => {
      if (name !== 'boot_a') return false
      calls += 1
      if (calls === 2) throw new Error('USB transfer error') // second part of the patched image
      return false === true
    }
    expect((await run('comma', true)).error).toBe(ErrorCode.FLASH_SYSTEM_FAILED)
    expect(device.parts.get('boot_a')).toEqual(before)
  })
})
