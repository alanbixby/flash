import { beforeAll, describe, expect, test, vi } from 'vitest'

import config from '../config'
import { ImageManager } from './image'
import { getManifest } from './manifest'

const CI = import.meta.env.CI
const MANIFEST_BRANCH = import.meta.env.MANIFEST_BRANCH
const EXPECTED_IMAGE_COUNTS = {
  release_mici: 32,
  release_tizi: 32,
  release_tici: 33,
}

const imageManager = new ImageManager()

beforeAll(async () => {
  globalThis.navigator = {
    storage: {
      estimate: vi.fn().mockImplementation(() => ({ quota: 10 * (1024 ** 3) })),
      getDirectory: () => ({
        getFileHandle: () => ({
          createWritable: vi.fn().mockImplementation(() => new WritableStream({
            write(_) {
              // Discard the chunk (do nothing with it)
            },
            close() { },
            abort(err) {
              console.error('Mock writable stream aborted:', err)
            },
          })),
        }),
        remove: vi.fn(),
      }),
    },
  }

  await imageManager.init()
})

for (const [branch, manifestUrl] of Object.entries(config.manifests)) {
  describe.skipIf(MANIFEST_BRANCH && branch !== MANIFEST_BRANCH)(`${branch} manifest`, async () => {
    const images = await getManifest(manifestUrl)

    // Check all images are present
    expect(images.length).toBe(EXPECTED_IMAGE_COUNTS[branch])

    let countGpt = 0

    for (const image of images) {
      if (image.gpt !== null) countGpt++

      const big = image.name === 'system' || image.name.startsWith('userdata_')
      describe(`${image.name} image`, async () => {
        test('xz archive', () => {
          expect(image.fileName, 'file to be uncompressed').not.toContain('.xz')
          if (image.name === 'system') {
            if (image.compressed) {
              expect(image.fileName, 'not to equal archive name').not.toEqual(image.archiveFileName)
              expect(image.archiveFileName, 'archive to be in xz format').toContain('.xz')
              expect(image.archiveUrl, 'archive url to be in xz format').toContain('.xz')
            } else {
              expect(image.fileName, 'to equal archive name').toEqual(image.archiveFileName)
              expect(image.archiveUrl, 'archive url to not be in xz format').not.toContain('.xz')
            }
          } else {
            expect(image.compressed, 'image to be compressed').toBe(true)
            expect(image.archiveFileName, 'archive to be in xz format').toContain('.xz')
            expect(image.archiveUrl, 'archive url to be in xz format').toContain('.xz')
          }
        })

        test.skipIf(big && !MANIFEST_BRANCH)('download', {
          timeout: (big ? 11 * 60 : 20) * 1000,
          repeats: 1,
        }, async () => {
          await imageManager.downloadImage(image)
        })
      })
    }

    // There should be one GPT image for each LUN
    expect(countGpt).toBe(6)
  })
}

// Userdata images that checkCompatibleDevice can pick for each device
const USERDATA_IMAGES = {
  tici: ['userdata_30'],
  tizi: ['userdata_89', 'userdata_90'],
  mici: ['userdata_89', 'userdata_90'],
}

// HTTP status of each URL, checked a few at a time and retrying connection errors (CI runners drop some)
async function headStatuses(urls) {
  const statuses = new Map()
  const queue = [...new Set(urls)]
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const url = queue.pop()
      for (let attempt = 1; ; attempt++) {
        try {
          statuses.set(url, (await fetch(url, { method: 'HEAD' })).status)
          break
        } catch (err) {
          if (attempt === 3) throw err
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
        }
      }
    }
  }))
  return statuses
}

describe('pinned AGNOS versions', () => {
  test('are unique', () => {
    const versions = config.agnosVersions.map((release) => release.version)
    expect(new Set(versions).size).toBe(versions.length)
  })

  for (const release of config.agnosVersions) {
    describe(`AGNOS ${release.version}`, () => {
      test(`ships with openpilot ${release.openpilot}`, async () => {
        expect(release.manifest).toContain(`/commaai/openpilot/${release.openpilot}/`)
        const launchEnv = await fetch(`https://raw.githubusercontent.com/commaai/openpilot/${release.openpilot}/launch_env.sh`)
          .then((response) => response.text())
        expect(launchEnv).toContain(`AGNOS_VERSION="${release.version}"`)
      })

      test('has downloadable images for its devices', { timeout: 30 * 1000 }, async () => {
        const images = await getManifest(release.manifest)
        const luns = images.filter((image) => image.gpt !== null).map((image) => image.gpt.lun).sort()
        expect(luns, 'one GPT image per LUN').toEqual([0, 1, 2, 3, 4, 5])
        const names = images.map((image) => image.name)
        for (const device of release.devices) {
          expect(names, device).toEqual(expect.arrayContaining(USERDATA_IMAGES[device]))
        }

        const statuses = await headStatuses(images.map((image) => image.archiveUrl))
        for (const image of images) expect(statuses.get(image.archiveUrl), image.archiveUrl).toBe(200)
      })
    })
  }
})
