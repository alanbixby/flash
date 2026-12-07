// Keep true black after the screen turns off: add the panel command to the kernel's bantian panel on-command, in the
// device trees appended to the kernel of an Android boot image (header v0, as every comma four boot image so far).
// The kernel resends that list each time the panel powers up; the bootloader's panel init only covers boot.
//
// Layout of every comma four boot image so far (agnos-builder build_kernel.sh): a 4096-byte header page, the kernel
// (Image or Image.gz, then 3-4 device trees end to end) padded to a page, then a 2048-byte block: an RSA signature
// over everything before it with comma's published key (boot-signing-key.js), then zeros.

import { PRIVATE_KEY_PKCS8, PUBLIC_KEY_SPKI } from './boot-signing-key'
import { OVSS_PULSES, ovssVariant } from './true-black'

const MAGIC = 'ANDROID!'
const FDT_MAGIC = 0xd00dfeed
const FDT_BEGIN_NODE = 1
const FDT_END_NODE = 2
const FDT_PROP = 3
const FDT_NOP = 4
const FDT_END = 9
const ON_COMMAND = 'qcom,mdss-dsi-on-command'
const PANEL_NODE = 'qcom,mdss_dsi_bantian_amoled'
// DSI command header: type 0x39 (DCS long write), last 1, vc 0, ack 0, wait 10 ms, payload length 2
const HEADER = [0x39, 0x01, 0x00, 0x00, 0x0a, 0x00, 0x02]
const PAGE = 4096
const SIGNATURE_BLOCK = 2048
const SIGNATURE = 256
const ID_SHA1 = 576 // header v0: 32-byte id, SHA-1 in the first 20 bytes, rest zero (mkbootimg)
const MARK = 596 // 12 zero bytes after the SHA-1: records what we added, so it can be removed exactly
// Mark suffix for a custom voltage that replaced the value of the kernel's own `05 00` (comma's fix, AGNOS 20.7 and
// later) instead of adding a write: removing it puts `05 00` back
const IN_PLACE = '<00'
const COMMA_WRITE = [0x05, 0x00]

/** Panel register write each variant adds right after `FE 05` (config.trueBlackXbl variants) */
export const PANEL_WRITES = {
  comma: COMMA_WRITE, // FE05:05 (OVSSDEF) = 00, as in agnos-kernel-sdm845 #160
  bxb: [0x2a, 0x01], // FE05:2A = 01
  // FE05:05 = 10 to 16, the custom voltage (OVSS_PULSES)
  ...Object.fromEntries(OVSS_PULSES.map((pulses) => [ovssVariant(pulses), [0x05, pulses]])),
}
const REGISTERS = [...new Set(Object.values(PANEL_WRITES).map(([reg]) => reg))]

const pad = (n, to) => Math.ceil(n / to) * to

const ascii = (bytes) => String.fromCharCode(...bytes)
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const b64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }

/**
 * How many bytes of a boot partition {@link patchBootImage} needs: header page, kernel pages and signature block.
 * @param {Uint8Array} header the first 4096 bytes of the partition
 */
export function bootImageLength(header) {
  if (header.length < PAGE || ascii(header.subarray(0, 8)) !== MAGIC) fail('not an Android boot image')
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (view.getUint32(36, true) !== PAGE) fail('unexpected page size')
  if (view.getUint32(40, true) !== 0 || view.getUint32(16, true) || view.getUint32(24, true)) fail('only header version 0 without a ramdisk is supported')
  return PAGE + pad(view.getUint32(8, true), PAGE) + SIGNATURE_BLOCK
}

/**
 * What an earlier patch recorded in the header (the 12 bytes after the id's SHA-1): its variant, or null if the
 * header records none (other data there isn't ours; {@link patchBootImage} refuses such an image).
 * @param {Uint8Array} header at least the first 4096 bytes of the partition
 */
export function bootPatchMark(header) {
  return readMark(header)?.variant ?? null
}

/** The recorded patch: its variant, and whether it changed the kernel's own `05 00` in place rather than adding a write */
function readMark(header) {
  if (ascii(header.subarray(0, 8)) !== MAGIC) return null
  const mark = ascii(header.subarray(MARK, MARK + 12)).replace(/\0+$/, '')
  if (!mark.startsWith('tb:')) return null
  const inPlace = mark.endsWith(IN_PLACE)
  const variant = mark.slice(3, inPlace ? -IN_PLACE.length : undefined)
  if (!Object.hasOwn(PANEL_WRITES, variant) || (inPlace && (PANEL_WRITES[variant][0] !== COMMA_WRITE[0] || variant === 'comma'))) {
    fail(`unknown patch ${mark} in the header id`)
  }
  return { variant, inPlace }
}

function fail(message) {
  throw new Error(`Boot image: ${message}`)
}

/** Decode a DSI command table: 7-byte headers, payload length big-endian at bytes 5-6 */
function decodeCommands(value) {
  const commands = []
  let i = 0
  while (i < value.length) {
    if (i + 7 > value.length) fail('panel command table is truncated')
    const end = i + 7 + ((value[i + 5] << 8) | value[i + 6])
    if (end > value.length) fail('panel command table is truncated')
    commands.push(value.subarray(i, end))
    i = end
  }
  return commands
}

/**
 * Parse one flattened device tree at `offset` and list its properties.
 * @returns {{ size: number, props: { path: string, name: string, at: number, length: number }[] }}
 */
function parseFdt(bytes, offset, limit) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset)
  if (limit - offset < 40 || view.getUint32(0) !== FDT_MAGIC) fail('bad device tree header')
  const size = view.getUint32(4)
  const offStruct = view.getUint32(8)
  const offStrings = view.getUint32(12)
  const offMem = view.getUint32(16)
  const version = view.getUint32(20)
  const sizeStrings = view.getUint32(32)
  const sizeStruct = view.getUint32(36)
  if (version !== 17 || offset + size > limit) fail('unexpected device tree version or size')
  if (offStruct % 4 || sizeStruct % 4 || !(40 <= offMem && offMem <= offStruct && offStruct + sizeStruct <= offStrings && offStrings + sizeStrings <= size)) {
    fail('unexpected device tree layout')
  }
  const string = (at) => {
    const start = offset + offStrings + at
    const end = bytes.indexOf(0, start)
    if (at >= sizeStrings || end < 0 || end >= offset + offStrings + sizeStrings) fail('bad device tree string')
    return ascii(bytes.subarray(start, end))
  }
  const props = []
  const path = []
  let model = null
  let p = offStruct
  const end = offStruct + sizeStruct
  for (;;) {
    if (p + 4 > end) fail('device tree structure is truncated')
    const token = view.getUint32(p)
    p += 4
    if (token === FDT_BEGIN_NODE) {
      const nul = bytes.indexOf(0, offset + p)
      if (nul < 0 || nul >= offset + end) fail('bad device tree node name')
      path.push(ascii(bytes.subarray(offset + p, nul)))
      p = pad(nul - offset + 1, 4)
    } else if (token === FDT_END_NODE) {
      if (!path.length) fail('unbalanced device tree')
      path.pop()
    } else if (token === FDT_PROP) {
      if (p + 8 > end) fail('device tree structure is truncated')
      const length = view.getUint32(p)
      const name = string(view.getUint32(p + 4))
      const at = p + 8
      if (at + length > end) fail('device tree property is truncated')
      props.push({ path: path.join('/'), name, at, length })
      if (name === 'model' && path.length === 1) model = ascii(bytes.subarray(offset + at, offset + at + length)).replace(/\0+$/, '')
      p = pad(at + length, 4)
    } else if (token === FDT_END) {
      if (path.length || p !== end) fail('device tree ends early')
      return { size, offStruct, sizeStruct, props, model }
    } else if (token !== FDT_NOP) {
      fail(`unknown device tree token ${token}`)
    }
  }
}

/** The device trees appended to the kernel: a contiguous chain that ends exactly at the end of the kernel */
function findDtbs(kernel) {
  let orphan = false // a device tree that parses but doesn't lead to the end: the chain has a gap or bad member
  for (let start = kernel.indexOf(0xd0); start >= 0; start = kernel.indexOf(0xd0, start + 1)) {
    if (kernel[start + 1] !== 0x0d || kernel[start + 2] !== 0xfe || kernel[start + 3] !== 0xed) continue
    const chain = []
    try {
      for (let at = start; at < kernel.length;) {
        const dtb = parseFdt(kernel, at, kernel.length)
        chain.push({ at, ...dtb })
        at += dtb.size
        if (at === kernel.length) {
          if (orphan) fail('a device tree before the appended ones does not lead to the end of the kernel')
          return chain
        }
      }
    } catch (err) {
      if (err.message.startsWith('Boot image: a device tree before')) throw err
      if (chain.length) orphan = true
    }
  }
  fail('no device trees found at the end of the kernel')
}

/**
 * Rewrite the bantian on-command properties of one device tree.
 * @param {(commands: Uint8Array[]) => Uint8Array[]|null} edit returns the new commands, or null to leave it
 */
function editDtb(kernel, dtb, edit) {
  const targets = dtb.props.filter((prop) => prop.name === ON_COMMAND && prop.path.split('/').includes(PANEL_NODE))
  if (!targets.length) return { bytes: kernel.subarray(dtb.at, dtb.at + dtb.size), changed: 0, panels: 0 }
  let out = kernel.subarray(dtb.at, dtb.at + dtb.size)
  let changed = 0
  // Back to front, so earlier offsets stay valid
  for (const prop of [...targets].sort((a, b) => b.at - a.at)) {
    const value = out.subarray(prop.at, prop.at + prop.length)
    if (out.subarray(prop.at + prop.length, prop.at + pad(prop.length, 4)).some(Boolean)) fail('nonzero device tree padding')
    const commands = edit(decodeCommands(value))
    if (!commands) continue
    const newValue = new Uint8Array(commands.reduce((n, c) => n + c.length, 0))
    commands.reduce((n, c) => (newValue.set(c, n), n + c.length), 0)
    const oldPadded = pad(prop.length, 4)
    const newPadded = pad(newValue.length, 4)
    const delta = newPadded - oldPadded
    const next = new Uint8Array(out.length + delta)
    next.set(out.subarray(0, prop.at))
    next.set(newValue, prop.at)
    next.set(out.subarray(prop.at + oldPadded), prop.at + newPadded)
    const view = new DataView(next.buffer)
    view.setUint32(prop.at - 8, newValue.length) // property length
    view.setUint32(4, view.getUint32(4) + delta) // totalsize
    view.setUint32(12, view.getUint32(12) + delta) // off_dt_strings (after the structure block)
    view.setUint32(36, view.getUint32(36) + delta) // size_dt_struct
    out = next
    changed++
  }
  return { bytes: out, changed, panels: targets.length }
}

const payload = (command) => command.subarray(7)
// DSI write packets that carry a register write: DCS short with 1 parameter, DCS long, generic 2-parameter, generic long
const WRITES = [0x15, 0x39, 0x23, 0x29]
const isWrite = (command) => WRITES.includes(command[0]) && payload(command).length >= 1
const isPageSelect = (command) => isWrite(command) && payload(command).length === 2 && payload(command)[0] === 0xfe

/** Index of the `FE 05` page select (any header), which must appear exactly once */
function page05(commands) {
  const at = commands.flatMap((c, i) => (isPageSelect(c) && payload(c)[1] === 0x05 ? [i] : []))
  if (at.length !== 1) fail(`expected one FE 05 page select in the panel on-command, found ${at.length}`)
  return at[0]
}

async function sha1Id(bytes, pageSize) {
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const kernelSize = view.getUint32(8, true)
  const data = new Uint8Array(kernelSize + 12)
  data.set(bytes.subarray(pageSize, pageSize + kernelSize))
  new DataView(data.buffer).setUint32(kernelSize, kernelSize, true) // then ramdisk (0 bytes) and its size, second likewise
  return new Uint8Array(await crypto.subtle.digest('SHA-1', data))
}

/**
 * Add (variant) or remove (null) the true black panel write in a boot image. Only the kernel's appended device
 * trees, the kernel size, the header id and the signature change, and the image keeps its length. Refuses anything
 * it doesn't fully recognize, including images not signed with comma's key.
 *
 * @param {Uint8Array} image exactly {@link bootImageLength} bytes from the start of the partition
 * @param {string|null} variant key of {@link PANEL_WRITES}, or null to undo what an earlier patch added
 * @returns {Promise<{ image: Uint8Array, changed: number, state: string }>} the new image (or the input when
 *   nothing changes), how many on-commands changed, and a short state description
 */
export async function patchBootImage(image, variant) {
  if (variant !== null && !Object.hasOwn(PANEL_WRITES, variant)) fail(`unknown variant ${variant}`)
  if (image.length < 4096 || ascii(image.subarray(0, 8)) !== MAGIC) fail('not an Android boot image')
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength)
  const kernelSize = view.getUint32(8, true)
  const ramdiskSize = view.getUint32(16, true)
  const secondSize = view.getUint32(24, true)
  const pageSize = view.getUint32(36, true)
  const headerVersion = view.getUint32(40, true)
  if (headerVersion !== 0 || pageSize !== PAGE) fail('only header version 0 with 4096-byte pages is supported')
  if (ramdiskSize || secondSize) fail('expected no ramdisk or second stage')
  const signed = PAGE + pad(kernelSize, PAGE)
  if (image.length !== signed + SIGNATURE_BLOCK) fail('image is not header, kernel pages and signature block')
  const kernel = image.subarray(PAGE, PAGE + kernelSize)
  if (image.subarray(PAGE + kernelSize, signed).some(Boolean)) fail('nonzero kernel padding')
  if (image.subarray(signed + SIGNATURE).some(Boolean)) fail('unexpected data after the signature')
  if (!equal([...(await sha1Id(image, pageSize))], [...image.subarray(ID_SHA1, ID_SHA1 + 20)])) fail('header id does not match the kernel')
  const publicKey = await crypto.subtle.importKey('spki', b64(PUBLIC_KEY_SPKI), RSA, false, ['verify'])
  if (!await crypto.subtle.verify(RSA, publicKey, image.subarray(signed, signed + SIGNATURE), image.subarray(0, signed))) {
    fail("not signed with comma's boot image key")
  }

  const mark = readMark(image)
  const added = mark?.variant ?? null
  if (!added && image.subarray(MARK, MARK + 12).some(Boolean)) fail('unexpected data in the header id')
  if (!added && !variant) return { image, changed: 0, state: 'not patched' }
  if (added && added === variant) {
    // Check the image really has what its header records: removing and adding it again must give the same bytes
    const again = await patchBootImage(await patchBootImage(image, null).then((r) => r.image), variant)
    if (!equal([...again.image], [...image])) fail('the header records a patch the kernel does not have')
    return { image, changed: 0, state: `already has ${variant}` }
  }

  const dtbs = findDtbs(kernel)
  const remove = added && PANEL_WRITES[added]
  const insert = variant && PANEL_WRITES[variant]
  let changed = 0
  let panels = 0
  let inserted = 0
  let replaced = 0 // custom voltages written over the kernel's own `05 00`
  let native = 0
  let nativeFix = null // the fix the kernel itself already has
  const edited = dtbs.map((dtb) => {
    const result = editDtb(kernel, dtb, (commands) => {
      let list = commands
      const page = page05(list)
      if (remove) {
        if (!equal([...(list[page + 1] ?? [])], [...HEADER, ...remove])) fail('the command an earlier patch added is missing')
        list = mark.inPlace ? list.toSpliced(page + 1, 1, new Uint8Array([...HEADER, ...COMMA_WRITE])) : list.toSpliced(page + 1, 1)
      }
      if (insert) {
        // What the kernel itself writes on page 05 (up to the next page select). One fix at a time: leave a kernel
        // that already has a fix as it is (comma 20.7+ has comma's, kernels with the 2A change have bxb's), except
        // that a custom voltage changes the value of comma's own `05 00`, and refuse one that sets those registers any
        // other way.
        const nextPage = list.findIndex((c, i) => i > page && isPageSelect(c))
        const section = list.slice(page + 1, nextPage < 0 ? list.length : nextPage)
        const writes = (reg) => section.filter((c) => isWrite(c) && payload(c)[0] === reg)
        const found = REGISTERS.filter((reg) => writes(reg).length)
        if (found.length > 1) fail('the kernel already has both fixes')
        if (found.length) {
          const existing = writes(found[0])
          const fix = existing.length === 1 ? Object.keys(PANEL_WRITES).find((key) => equal([...payload(existing[0])], PANEL_WRITES[key])) : null
          if (!fix) fail(`the kernel already sets FE05:${found[0].toString(16).padStart(2, '0')} differently`)
          if (fix === 'comma' && insert[0] === COMMA_WRITE[0] && variant !== 'comma') {
            if (!equal([...(list[page + 1] ?? [])], [...HEADER, ...COMMA_WRITE])) fail("the kernel's own FE05:05 write is not right after FE 05")
            replaced++
            return list.toSpliced(page + 1, 1, new Uint8Array([...HEADER, ...insert]))
          }
          if (nativeFix && nativeFix !== fix) fail('the panel on-commands disagree')
          nativeFix = fix
          native++
          return remove ? list : null
        }
        list = list.toSpliced(page + 1, 0, new Uint8Array([...HEADER, ...insert]))
        inserted++
      }
      return list
    })
    changed += result.changed
    panels += result.panels
    return result.bytes
  })
  if (!panels) fail('no bantian panel on-command in the kernel device trees')
  const mici = dtbs.filter((dtb) => dtb.model === 'comma mici')
  if (mici.length !== 1 || !mici[0].props.some((prop) => prop.name === ON_COMMAND && prop.path.split('/').includes(PANEL_NODE))) {
    fail('expected one comma mici device tree with the bantian panel')
  }
  if ((native && inserted) || (native && replaced) || (inserted && replaced)) fail('the panel on-commands disagree')
  if (native && !added) return { image, changed: 0, state: `kernel already has ${nativeFix}` }

  const dtbStart = dtbs[0].at
  const newKernelSize = dtbStart + edited.reduce((n, d) => n + d.length, 0)
  if (pad(newKernelSize, pageSize) !== pad(kernelSize, pageSize)) fail('not enough room in the last kernel page')
  const out = image.slice()
  out.fill(0, pageSize + dtbStart, pageSize + pad(kernelSize, pageSize))
  edited.reduce((at, d) => (out.set(d, at), at + d.length), pageSize + dtbStart)
  new DataView(out.buffer).setUint32(8, newKernelSize, true)
  out.set(await sha1Id(out, pageSize), ID_SHA1)
  out.fill(0, MARK, MARK + 12)
  if (inserted || replaced) out.set(new TextEncoder().encode(`tb:${variant}${replaced ? IN_PLACE : ''}`), MARK)
  const privateKey = await crypto.subtle.importKey('pkcs8', b64(PRIVATE_KEY_PKCS8), RSA, false, ['sign'])
  out.set(new Uint8Array(await crypto.subtle.sign(RSA, privateKey, out.subarray(0, signed))), signed)
  return { image: out, changed, state: [added && `removed ${added}`, inserted && `added ${variant}`, replaced && `added ${variant} in place of comma`, native && `kernel already has ${nativeFix}`].filter(Boolean).join(', ') }
}
