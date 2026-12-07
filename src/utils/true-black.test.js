import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { XzReadableStream } from 'xz-decompress'

import config from '../config'
import catalog from '../agnos-catalog.json'
import { ManifestImage, withTrueBlackXbl } from './manifest'
import { OVSS_PULSES, deriveXbl, ovssVariant, ovssVolts, planXbl as planXblFor, variantOvss } from './true-black'

const STOCK = 'e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb'
const NATIVE = 'f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729' // AGNOS 20.7: comma's fix built in

function image(name, hash) {
  return new ManifestImage({ name, hash_raw: hash, url: `https://example.com/${name}-${hash}.img.xz`, size: 1, sparse: false, has_ab: true })
}

describe('withTrueBlackXbl', () => {
  test.each(['comma', 'bxb'])('swaps only the xbl image for its %s build, and verifies it', (variant) => {
    const manifest = [image('xbl', STOCK), image('abl', 'a'.repeat(64)), image('boot', 'b'.repeat(64))]
    const patched = withTrueBlackXbl(manifest, config.trueBlackXbl, variant)
    const build = config.trueBlackXbl[STOCK].variants[variant]
    const xbl = patched.find((i) => i.name === 'xbl')
    expect(xbl).toBeInstanceOf(ManifestImage)
    expect(xbl).toMatchObject({ partitionName: 'xbl', hasAB: true, hash: build.hash, verifySha256: build.hash, archiveUrl: build.url, fileName: `xbl-${build.hash}.img`, compressed: true })
    expect(patched.filter((i) => i.name !== 'xbl')).toEqual(manifest.filter((i) => i.name !== 'xbl'))
    expect(manifest[0].hash).toBe(STOCK)
    expect(manifest[0].verifySha256).toBeNull()
  })

  test('returns null when there is no build for the xbl or the variant', () => {
    expect(withTrueBlackXbl([image('xbl', 'c'.repeat(64))], config.trueBlackXbl, 'comma')).toBeNull()
    expect(withTrueBlackXbl([image('boot', 'b'.repeat(64))], config.trueBlackXbl, 'comma')).toBeNull()
    expect(withTrueBlackXbl([image('xbl', STOCK)], config.trueBlackXbl, 'other')).toBeNull()
  })
})

describe('bundled true black bootloaders', () => {
  const builds = Object.entries(config.trueBlackXbl)
    .flatMap(([stock, family]) => Object.entries(family.variants).map(([variant, build]) => [stock, variant, build]))
    .filter(([, , build]) => build.url.startsWith('/'))
  const unpack = async (url) => {
    const bytes = readFileSync(join(process.cwd(), 'public', url))
    return new Uint8Array(await new Response(new XzReadableStream(new Response(bytes).body)).arrayBuffer())
  }
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
  // The UEFI volume inside an xbl: ELF segment 11, FFS file at 0x2b4d8, a GUID-defined section holding a gzip stream
  const volume = (image, crcAt) => {
    const view = new DataView(image.buffer, image.byteOffset)
    const phoff = Number(view.getBigUint64(0x20, true))
    const segment = Number(view.getBigUint64(phoff + 11 * view.getUint16(0x36, true) + 8, true))
    const section = segment + 0x2b4d8 + 24
    return gunzipSync(image.subarray(section + view.getUint16(section + 20, true), crcAt + 8))
  }
  for (const [stock, variant, build] of builds) {
    test(`the ${variant} build replacing ${stock.slice(0, 8)} unpacks to its hash`, async () => {
      if (!build.template) return expect(sha256(await unpack(build.url))).toBe(build.hash)
      // Derived from its template: matches its hash, and its volume is the template's with only the value changed
      const template = await unpack(build.template.url)
      expect(sha256(template)).toBe(build.template.hash)
      const derived = await deriveXbl(template, build)
      expect(sha256(derived)).toBe(build.hash)
      const [before, after] = [volume(template, build.template.crcAt), volume(derived, build.template.crcAt)]
      const changed = [...after.keys()].filter((i) => before[i] !== after[i])
      expect(after.length).toBe(before.length)
      expect(changed.length).toBeLessThanOrEqual(2)
      const before05 = Buffer.from(' 39 FE 05\n FF 0A\n 39 05 ')
      expect(after.indexOf(before05)).toBe(after.lastIndexOf(before05))
      const at = after.indexOf(before05) + before05.length
      expect(after.subarray(at, at + 2).toString()).toBe(build.template.digits)
      expect(changed.every((i) => i === at || i === at + 1)).toBe(true)
    })
  }
})

// Network: every comma four AGNOS version the flasher offers must have a true black bootloader
const miciManifests = [
  ['latest', config.manifests.release_mici],
  ...config.agnosVersions.filter((r) => r.devices.includes('mici')).map((r) => [r.version, r.manifest]),
  ...catalog.nightly.filter((b) => b.devices.includes('mici')).map((b) => [`${b.version} (nightly)`, b.manifest]),
]

describe('comma four AGNOS versions', () => {
  test.each(miciManifests)('%s has a true black bootloader', { timeout: 30 * 1000 }, async (_, url) => {
    const agnos = await fetch(url.replace('all-partitions', 'agnos')).then((r) => r.json())
    const xbl = agnos.find((i) => i.name === 'xbl')
    expect(Object.keys(config.trueBlackXbl)).toContain(xbl.hash_raw)
  })
})

describe('planXbl', () => {
  const builds = config.trueBlackXbl
  const [stockA, familyA] = [STOCK, builds[STOCK]]
  const [stockB, familyB] = Object.entries(builds).find(([stock, family]) => stock !== STOCK && family.variants.bxb)
  const { comma: commaA, bxb: bxbA } = familyA.variants
  // hashes of the installed partition at each family size: `hash` at its family's size, something else elsewhere
  const installed = (hash) => {
    const size = Object.entries(builds).find(([stock, f]) => stock === hash || Object.values(f.variants).some((b) => b.hash === hash))?.[1].size
    return Object.fromEntries([...new Set(Object.values(builds).map((f) => f.size))].map((s) => [s, s === size ? hash : 'f'.repeat(64)]))
  }
  const pick = ({ hash, url }, family) => ({ hash, url, size: family.size })
  const planXbl = (current, variant, xbls) => {
    const plan = planXblFor(installed(current), variant, xbls)
    if (plan) expect(plan.current).toBe(current)
    return plan && { hash: plan.hash, url: plan.url, size: plan.size }
  }

  test('installs a true black build of the installed family, switches variants, or puts stock back', () => {
    expect(planXbl(stockA, 'comma', builds)).toEqual(pick(commaA, familyA))
    expect(planXbl(stockA, 'bxb', builds)).toEqual(pick(bxbA, familyA))
    expect(planXbl(bxbA.hash, 'comma', builds)).toEqual(pick(commaA, familyA))
    expect(planXbl(commaA.hash, 'bxb', builds)).toEqual(pick(bxbA, familyA))
    expect(planXbl(commaA.hash, 'comma', builds)).toEqual(pick(commaA, familyA))
    expect(planXbl(bxbA.hash, null, builds)).toEqual({ hash: stockA, url: familyA.stockUrl, size: familyA.size })
    expect(planXbl(commaA.hash, null, builds)).toEqual({ hash: stockA, url: familyA.stockUrl, size: familyA.size })
    expect(planXbl(stockB, 'comma', builds)).toEqual(pick(familyB.variants.comma, familyB))
    expect(planXbl(stockB, null, builds)).toEqual({ hash: stockB, url: familyB.stockUrl, size: familyB.size })
  })

  test("AGNOS 20.7's bootloader is its own comma build, and has no bxb build", () => {
    expect(planXbl(NATIVE, 'comma', builds)).toEqual({ hash: NATIVE, url: builds[NATIVE].stockUrl, size: 3281232 })
    expect(planXbl(NATIVE, null, builds)).toEqual({ hash: NATIVE, url: builds[NATIVE].stockUrl, size: 3281232 })
    expect(planXbl(NATIVE, 'bxb', builds)).toBeNull()
  })

  test('every family has a custom voltage build for each offered pulse count, including AGNOS 20.7', () => {
    for (const family of Object.values(builds)) {
      for (const pulses of OVSS_PULSES) expect(Object.keys(family.variants)).toContain(ovssVariant(pulses))
    }
    expect(planXbl(NATIVE, 'o14', builds)).toEqual(pick(builds[NATIVE].variants.o14, builds[NATIVE]))
    expect(planXbl(builds[NATIVE].variants.o14.hash, 'o12', builds)).toEqual(pick(builds[NATIVE].variants.o12, builds[NATIVE]))
    expect(planXbl(builds[NATIVE].variants.o14.hash, null, builds)).toEqual({ hash: NATIVE, url: builds[NATIVE].stockUrl, size: 3281232 })
    expect(planXbl(commaA.hash, 'o14', builds)).toEqual(pick(familyA.variants.o14, familyA))
  })

  test('refuses an unknown bootloader or variant', () => {
    expect(planXbl('0'.repeat(64), 'comma', builds)).toBeNull()
    expect(planXbl('0'.repeat(64), null, builds)).toBeNull()
    expect(planXbl(stockA, 'other', builds)).toBeNull()
  })

  test('stock images come from comma and match their hash', () => {
    for (const [stock, build] of Object.entries(builds)) expect(build.stockUrl).toBe(`https://commadist.azureedge.net/agnosupdate/xbl-${stock}.img.xz`)
  })
})

describe('custom voltage', () => {
  test('maps pulse counts to volts and variants', () => {
    expect(OVSS_PULSES.length).toBe(33)
    expect([OVSS_PULSES[0], OVSS_PULSES.at(-1)].map(ovssVolts)).toEqual([-5.2, -2]) // the panel's ELVSS range
    expect(ovssVolts(0x05)).toBe(-5)
    expect(ovssVolts(0x0f)).toBe(-4)
    expect(ovssVolts(0x14)).toBe(-3.5)
    expect(ovssVariant(0x14)).toBe('o14')
    expect(ovssVariant(0x03)).toBe('o03')
    expect(OVSS_PULSES.every((pulses) => variantOvss(ovssVariant(pulses)) === pulses)).toBe(true)
    expect(variantOvss('o14')).toBe(0x14)
    expect(variantOvss('o24')).toBeNull() // outside the panel's range
    expect(variantOvss('o3')).toBeNull()
    expect(variantOvss('comma')).toBeNull()
    expect(variantOvss(null)).toBeNull()
  })
})
