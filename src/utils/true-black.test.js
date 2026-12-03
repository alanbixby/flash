import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { XzReadableStream } from 'xz-decompress'

import config from '../config'
import catalog from '../agnos-catalog.json'
import { ManifestImage, withTrueBlackXbl } from './manifest'
import { planXbl as planXblFor } from './true-black'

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
  for (const [stock, variant, build] of builds) {
    test(`the ${variant} build replacing ${stock.slice(0, 8)} unpacks to its hash`, async () => {
      const bytes = readFileSync(join(process.cwd(), 'public', build.url))
      const stream = new XzReadableStream(new Response(bytes).body)
      const unpacked = Buffer.from(await new Response(stream).arrayBuffer())
      expect(createHash('sha256').update(unpacked).digest('hex')).toBe(build.hash)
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

  test('refuses an unknown bootloader or variant', () => {
    expect(planXbl('0'.repeat(64), 'comma', builds)).toBeNull()
    expect(planXbl('0'.repeat(64), null, builds)).toBeNull()
    expect(planXbl(stockA, 'other', builds)).toBeNull()
  })

  test('stock images come from comma and match their hash', () => {
    for (const [stock, build] of Object.entries(builds)) expect(build.stockUrl).toBe(`https://commadist.azureedge.net/agnosupdate/xbl-${stock}.img.xz`)
  })
})
