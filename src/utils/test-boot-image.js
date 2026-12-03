// Synthetic comma four boot images for tests: header v0, kernel + appended device trees, signed like comma's
import { createHash } from 'node:crypto'

import { PRIVATE_KEY_PKCS8, PUBLIC_KEY_SPKI } from './boot-signing-key'

export const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
const der = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const signingKey = await crypto.subtle.importKey('pkcs8', der(PRIVATE_KEY_PKCS8), RSA, false, ['sign'])
const verifyingKey = await crypto.subtle.importKey('spki', der(PUBLIC_KEY_SPKI), RSA, false, ['verify'])
export const signedLength = (image) => image.length - 2048
export const signatureValid = (image) => crypto.subtle.verify(RSA, verifyingKey, image.subarray(signedLength(image), signedLength(image) + 256), image.subarray(0, signedLength(image)))
export async function sign(image) {
  image.set(new Uint8Array(await crypto.subtle.sign(RSA, signingKey, image.subarray(0, signedLength(image)))), signedLength(image))
  return image
}

export const PAGE = 4096
export const cmd = (...payload) => [0x39, 0x01, 0x00, 0x00, 0x0a, 0x00, payload.length, ...payload]
export const STOCK = [...cmd(0xfe, 0x05), ...cmd(0x91, 0x00), ...cmd(0x00, 0x00), ...cmd(0xfe, 0x01), ...cmd(0x1c, 0x99), ...cmd(0xfe, 0x00), ...cmd(0x11)]
const PANEL = ['', 'soc', 'qcom,mdss_mdp@ae00000', 'qcom,mdss_dsi_bantian_amoled', 'qcom,mdss-dsi-display-timings', 'timing@0']

const be32 = (n) => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const padTo4 = (bytes) => [...bytes, ...Array((4 - (bytes.length % 4)) % 4).fill(0)]
const text = (s) => [...new TextEncoder().encode(s)]

/** A minimal flattened device tree: a `model` property, and the panel on-command at `path` if given */
export function fdt(model, onCommand, path = PANEL) {
  const strings = [...text('model\0'), ...text('qcom,mdss-dsi-on-command\0')]
  const prop = (nameOff, value) => [...be32(3), ...be32(value.length), ...be32(nameOff), ...padTo4(value)]
  const begin = (name) => [...be32(1), ...padTo4(text(`${name}\0`))]
  let struct = [...begin(''), ...prop(0, text(`${model}\0`))]
  if (onCommand) {
    for (const name of path.slice(1)) struct.push(...begin(name))
    struct.push(...prop(6, onCommand))
    for (let i = 1; i < path.length; i++) struct.push(...be32(2))
  }
  struct.push(...be32(2), ...be32(9))
  const offStruct = 40 + 16
  const offStrings = offStruct + struct.length
  const total = offStrings + strings.length
  const header = [0xd00dfeed, total, offStruct, offStrings, 40, 17, 16, 0, strings.length, struct.length].flatMap(be32)
  return [...header, ...Array(16).fill(0), ...struct, ...strings]
}

/** A header v0 boot image like comma's: kernel = fake Image + device trees, padding, then the signature block */
export async function bootImage(dtbs, { kernelPrefix = 5000, signed = true, tweak } = {}) {
  const kernel = new Uint8Array([...Array(kernelPrefix).fill(0x42), ...dtbs.flat()])
  const kernelPages = Math.ceil(kernel.length / PAGE) * PAGE
  const image = new Uint8Array(PAGE + kernelPages + 2048)
  image.set(text('ANDROID!'))
  const view = new DataView(image.buffer)
  view.setUint32(8, kernel.length, true)
  view.setUint32(36, PAGE, true)
  image.set(text('console=ttyMSM0'), 64)
  image.set(kernel, PAGE)
  tweak?.(image)
  const ids = new Uint8Array(kernel.length + 12)
  ids.set(image.subarray(PAGE, PAGE + kernel.length))
  new DataView(ids.buffer).setUint32(kernel.length, kernel.length, true)
  image.set(createHash('sha1').update(ids).digest(), 576)
  return signed ? sign(image) : image
}

export const stockImage = () => bootImage([fdt('comma tizi'), fdt('comma mici', STOCK), fdt('ultimate provisioning', STOCK)])
export const onCommands = (image) => {
  const hex = Buffer.from(image).toString('hex')
  const at = [...hex.matchAll(/390100000a0002fe05/g)].map((m) => m.index / 2)
  return at.map((i) => [...image.subarray(i + 9, i + 18)])
}

