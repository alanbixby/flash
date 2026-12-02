import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { XzReadableStream } from 'xz-decompress'

import config from '../config'
import catalog from '../agnos-catalog.json'
import { ManifestImage, withTrueBlackXbl } from './manifest'
import { planXbl } from './true-black'

const STOCK = 'e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb'

function image(name, hash) {
  return new ManifestImage({ name, hash_raw: hash, url: `https://example.com/${name}-${hash}.img.xz`, size: 1, sparse: false, has_ab: true })
}

describe('withTrueBlackXbl', () => {
  test('swaps only the xbl image for its true black build, and verifies it', () => {
    const manifest = [image('xbl', STOCK), image('abl', 'a'.repeat(64)), image('boot', 'b'.repeat(64))]
    const patched = withTrueBlackXbl(manifest, config.trueBlackXbl)
    const build = config.trueBlackXbl[STOCK]
    const xbl = patched.find((i) => i.name === 'xbl')
    expect(xbl).toBeInstanceOf(ManifestImage)
    expect(xbl).toMatchObject({ partitionName: 'xbl', hasAB: true, hash: build.hash, verifySha256: build.hash, archiveUrl: build.url, fileName: `xbl-${build.hash}.img`, compressed: true })
    expect(patched.filter((i) => i.name !== 'xbl')).toEqual(manifest.filter((i) => i.name !== 'xbl'))
    expect(manifest[0].hash).toBe(STOCK)
    expect(manifest[0].verifySha256).toBeNull()
  })

  test('returns null when there is no build for the xbl', () => {
    expect(withTrueBlackXbl([image('xbl', 'c'.repeat(64))], config.trueBlackXbl)).toBeNull()
    expect(withTrueBlackXbl([image('boot', 'b'.repeat(64))], config.trueBlackXbl)).toBeNull()
  })
})

describe('bundled true black bootloaders', () => {
  for (const [stock, build] of Object.entries(config.trueBlackXbl)) {
    test(`replacing ${stock.slice(0, 8)} unpack to their hash`, async () => {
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
  const [stockA, buildA] = Object.entries(builds)[0]
  const [stockB, buildB] = Object.entries(builds)[1]

  test('installs the true black build of the installed family, or puts stock back', () => {
    expect(planXbl(stockA, true, builds)).toEqual({ hash: buildA.hash, url: buildA.url })
    expect(planXbl(buildA.hash, true, builds)).toEqual({ hash: buildA.hash, url: buildA.url })
    expect(planXbl(buildA.hash, false, builds)).toEqual({ hash: stockA, url: buildA.stockUrl })
    expect(planXbl(stockB, true, builds)).toEqual({ hash: buildB.hash, url: buildB.url })
    expect(planXbl(stockB, false, builds)).toEqual({ hash: stockB, url: buildB.stockUrl })
  })

  test('refuses an unknown bootloader', () => {
    expect(planXbl('0'.repeat(64), true, builds)).toBeNull()
    expect(planXbl('0'.repeat(64), false, builds)).toBeNull()
  })

  test('stock images come from comma and match their hash', () => {
    for (const [stock, build] of Object.entries(builds)) expect(build.stockUrl).toBe(`https://commadist.azureedge.net/agnosupdate/xbl-${stock}.img.xz`)
  })
})
