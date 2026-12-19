import { afterEach, describe, expect, test, vi } from 'vitest'

import catalog from '../agnos-catalog.json'
import { fileUrl, isKnownBootChain, parseForkSource, resolveFork } from './fork'

describe('parseForkSource', () => {
  test.each([
    ['https://gitlab.com/StarPilotHQ/starpilot/-/tree/stable', { host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'stable' }],
    ['gitlab.com/StarPilotHQ/starpilot@testing', { host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'testing' }],
    ['gitlab:group/sub/project@feature/x', { host: 'gitlab', repo: 'group/sub/project', branch: 'feature/x' }],
    ['https://github.com/sunnypilot/sunnypilot/tree/release-mici', { host: 'github', repo: 'sunnypilot/sunnypilot', branch: 'release-mici' }],
    ['https://github.com/commaai/openpilot/tree/feature/a-b', { host: 'github', repo: 'commaai/openpilot', branch: 'feature/a-b' }],
    ['sunnypilot/sunnypilot@staging', { host: 'github', repo: 'sunnypilot/sunnypilot', branch: 'staging' }],
    ['  github.com/commaai/openpilot.git@master ', { host: 'github', repo: 'commaai/openpilot', branch: 'master' }],
    ['sunnypilot/staging', { host: 'github', repo: 'sunnypilot/openpilot', branch: 'staging', orRepo: 'sunnypilot/staging' }],
    ['github:someone/feature/x', { host: 'github', repo: 'someone/openpilot', branch: 'feature/x' }],
    ['github.com/sunnypilot/sunnypilot', { host: 'github', repo: 'sunnypilot/sunnypilot', branch: null }],
    ['gitlab:group/project', { host: 'gitlab', repo: 'group/project', branch: null }],
    ['sunnypilot/openpilot', { host: 'github', repo: 'sunnypilot/openpilot', branch: null }],
  ])('%s', (input, expected) => {
    expect(parseForkSource(input)).toEqual(expected)
  })

  test.each([
    ['sunnypilot', /repository path/],
    ['a/b/c@main', /GitHub repository/],
    ['owner/repo@../x', /branch name/],
    ['owner/repo@a b', /branch name/],
    ['https://example.com/a/b@main', /GitHub repository/],
  ])('refuses %s', (input, message) => {
    expect(() => parseForkSource(input)).toThrow(message)
  })
})

test('builds file URLs pinned to a commit', () => {
  const c = 'a'.repeat(40)
  expect(fileUrl('github', 'o/r', c, 'launch_env.sh')).toBe(`https://raw.githubusercontent.com/o/r/${c}/launch_env.sh`)
  expect(fileUrl('gitlab', 'g/p', c, 'a/b.json')).toBe(`https://gitlab.com/api/v4/projects/g%2Fp/repository/files/a%2Fb.json/raw?ref=${c}`)
})

describe('resolveFork', () => {
  afterEach(() => vi.unstubAllGlobals())

  const COMMIT = '7e622f1f01ca49817ef128b9b7545f2ca604b1d5'
  const DIR = 'openpilot%2Fcommon%2Fhardware%2Fcomma'
  const P = 'https://gitlab.com/api/v4/projects/StarPilotHQ%2Fstarpilot/repository'
  const partitions = [
    { name: 'gpt_main_0', hash_raw: '0'.repeat(64), url: 'https://x/gpt.img.xz', gpt: { lun: 0 } },
    { name: 'boot', hash_raw: '1'.repeat(64), url: 'https://x/boot-stock.img.xz' },
    { name: 'userdata_90', hash_raw: '2'.repeat(64), url: 'https://x/userdata.img.xz' },
  ]
  const agnos = [{ name: 'boot', hash_raw: '3'.repeat(64), url: 'https://y/boot-fork.img.xz' }]

  function serve(files) {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (!(url in files)) return new Response('', { status: 404 })
      const body = files[url]
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 })
    }))
  }

  test('pins the branch commit and overlays agnos.json on all-partitions.json', async () => {
    serve({
      [`${P}/branches/stable`]: { commit: { id: COMMIT } },
      [`${P}/files/launch_env.sh/raw?ref=${COMMIT}`]: '  export AGNOS_VERSION="20.6.1"\n',
      [`${P}/files/${DIR}%2Fagnos.json/raw?ref=${COMMIT}`]: agnos,
      [`${P}/files/${DIR}%2Fall-partitions.json/raw?ref=${COMMIT}`]: partitions,
    })
    const fork = await resolveFork({ host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'stable' })
    expect(fork).toMatchObject({ commit: COMMIT, version: '20.6.1', manifestUrl: `${P}/files/${DIR}%2Fall-partitions.json/raw?ref=${COMMIT}` })
    expect(fork.images.map((i) => i.url)).toEqual(['https://x/gpt.img.xz', 'https://y/boot-fork.img.xz', 'https://x/userdata.img.xz'])
  })

  describe('sunnypilot builds without userdata', () => {
    const gpts = Array.from({ length: 6 }, (_, lun) => ({
      name: 'gpt_main_' + lun, hash_raw: String(lun).repeat(64), gpt: { lun, start_sector: 0, num_sectors: 6 },
    }))
    const system = { name: 'system', url: 'https://y/system.img.xz' }
    const images = [...gpts, partitions[1], system]
    const userdata = [{ name: 'userdata_89' }, partitions[2]]
    const stock = 'https://raw.githubusercontent.com/commaai/openpilot/v1.0/openpilot/common/hardware/comma/all-partitions.json'

    function resolve(branch, forkImages = images, version = '20.8-sunnypilot.1') {
      const repo = 'sunnypilot/sunnypilot'
      const base = 'https://raw.githubusercontent.com/' + repo + '/' + COMMIT
      serve({
        ['https://api.github.com/repos/' + repo + '/commits/' + branch]: { sha: COMMIT },
        [base + '/launch_env.sh']: 'export AGNOS_VERSION="' + version + '"',
        [base + '/openpilot/common/hardware/comma/agnos.json']: agnos,
        [base + '/openpilot/common/hardware/comma/all-partitions.json']: forkImages,
        [stock]: [...images, ...userdata],
      })
      return resolveFork(parseForkSource(repo + '@' + branch))
    }

    test.each(['staging', 'dev'])('keeps the pinned %s build and adds only the matching release userdata', async (branch) => {
      const fork = await resolve(branch)
      expect(fork).toMatchObject({ version: '20.8-sunnypilot.1', commit: COMMIT, branch })
      expect(fork.images).toEqual([...gpts, agnos[0], system, ...userdata])
    })

    test('refuses a changed or incomplete layout and an unknown base release', async () => {
      await expect(resolve('dev', [{ ...gpts[0], hash_raw: 'f'.repeat(64) }, ...images.slice(1)])).rejects.toThrow(/partition/)
      await expect(resolve('dev', [{ ...gpts[0], gpt: gpts[1].gpt }, ...images.slice(1)])).rejects.toThrow(/partition/)
      await expect(resolve('dev', images.slice(1))).rejects.toThrow(/partition/)
      await expect(resolve('dev', images.slice(0, -1))).rejects.toThrow(/partition/)
      await expect(resolve('dev', images, '999-sunnypilot.1')).rejects.toThrow(/userdata/)
    })

    test('leaves a fork that supplies its own userdata alone', async () => {
      const fork = await resolve('dev', [...images, partitions[2]])
      expect(fork.images).toEqual([...gpts, agnos[0], system, partitions[2]])
      expect(fetch).not.toHaveBeenCalledWith(stock, expect.anything())
    })
  })

  test('refuses a missing branch, an unpinned version, or no full manifest', async () => {
    const source = { host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'stable' }
    serve({})
    await expect(resolveFork(source)).rejects.toThrow(/Can't find branch stable/)
    serve({ [`${P}/branches/stable`]: { commit: { id: COMMIT } }, [`${P}/files/launch_env.sh/raw?ref=${COMMIT}`]: 'export AGNOS_VERSION="$(< /VERSION)"' })
    await expect(resolveFork(source)).rejects.toThrow(/doesn't pin an AGNOS version/)
    serve({
      [`${P}/branches/stable`]: { commit: { id: COMMIT } },
      [`${P}/files/launch_env.sh/raw?ref=${COMMIT}`]: 'export AGNOS_VERSION="20.6.1"',
      [`${P}/files/${DIR}%2Fagnos.json/raw?ref=${COMMIT}`]: agnos,
    })
    await expect(resolveFork(source)).rejects.toThrow(/no full partition manifest/)
  })

  test('reads author/x as a branch of author/openpilot, or else as the repository author/x', async () => {
    const GH = 'https://api.github.com/repos'
    const RAW = 'https://raw.githubusercontent.com'
    const files = (repo) => ({
      [`${RAW}/${repo}/${COMMIT}/launch_env.sh`]: 'export AGNOS_VERSION="20.6.1"',
      [`${RAW}/${repo}/${COMMIT}/${'openpilot/common/hardware/comma'}/agnos.json`]: agnos,
      [`${RAW}/${repo}/${COMMIT}/${'openpilot/common/hardware/comma'}/all-partitions.json`]: partitions,
    })
    serve({ [`${GH}/sunnypilot/openpilot/commits/staging`]: { sha: COMMIT }, ...files('sunnypilot/openpilot') })
    expect(await resolveFork(parseForkSource('sunnypilot/staging'))).toMatchObject({ repo: 'sunnypilot/openpilot', branch: 'staging', commit: COMMIT })
    expect((await resolveFork(parseForkSource('sunnypilot/staging'))).orRepo).toBeUndefined()

    serve({ [`${GH}/sunnypilot/sunnypilot`]: { default_branch: 'master' }, [`${GH}/sunnypilot/sunnypilot/commits/master`]: { sha: COMMIT }, ...files('sunnypilot/sunnypilot') })
    expect(await resolveFork(parseForkSource('sunnypilot/sunnypilot'))).toMatchObject({ repo: 'sunnypilot/sunnypilot', branch: 'master', commit: COMMIT })

    serve({})
    await expect(resolveFork(parseForkSource('sunnypilot/nope'))).rejects.toThrow("Can't find branch nope in sunnypilot/openpilot, or a repository sunnypilot/nope")
  })

  test('uses the default branch when none is given', async () => {
    serve({
      'https://gitlab.com/api/v4/projects/StarPilotHQ%2Fstarpilot': { default_branch: 'stable' },
      [`${P}/branches/stable`]: { commit: { id: COMMIT } },
      [`${P}/files/launch_env.sh/raw?ref=${COMMIT}`]: 'export AGNOS_VERSION="20.6.1"',
      [`${P}/files/${DIR}%2Fagnos.json/raw?ref=${COMMIT}`]: agnos,
      [`${P}/files/${DIR}%2Fall-partitions.json/raw?ref=${COMMIT}`]: partitions,
    })
    expect(await resolveFork(parseForkSource('gitlab.com/StarPilotHQ/starpilot'))).toMatchObject({ repo: 'StarPilotHQ/starpilot', branch: 'stable', commit: COMMIT })
    serve({})
    await expect(resolveFork(parseForkSource('gitlab.com/StarPilotHQ/nope'))).rejects.toThrow("Can't find the repository StarPilotHQ/nope")
  })

  test("reports a branch an existing GitHub repository doesn't have as missing", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"No commit found for SHA: nope"}', { status: 422 })))
    await expect(resolveFork({ host: 'github', repo: 'sunnypilot/openpilot', branch: 'nope' })).rejects.toThrow("Can't find branch nope in sunnypilot/openpilot")
  })
})

describe('isKnownBootChain', () => {
  const chainImages = (chain) => ['xbl', 'xbl_config', 'abl', 'aop', 'devcfg'].map((name) => ({ name, hash_raw: chain[name] }))

  test('accepts a chain comma shipped for the device, and only for that device', () => {
    const mici = catalog.bootChains.find((c) => c.devices.includes('mici'))
    expect(isKnownBootChain(chainImages(mici), 'mici')).toBe(true)
    const ticiOnly = catalog.bootChains.find((c) => !c.devices.includes('mici'))
    expect(isKnownBootChain(chainImages(ticiOnly), 'mici')).toBe(false)
  })

  test('refuses a changed or missing boot image', () => {
    const images = chainImages(catalog.bootChains[0])
    expect(isKnownBootChain(images.map((i) => (i.name === 'abl' ? { ...i, hash_raw: 'f'.repeat(64) } : i)), catalog.bootChains[0].devices[0])).toBe(false)
    expect(isKnownBootChain(images.filter((i) => i.name !== 'aop'), catalog.bootChains[0].devices[0])).toBe(false)
  })

  test("StarPilot's boot chain is comma's for the comma four", () => {
    const starpilot = { xbl: 'e8acf2a9', xbl_config: '758552ec', abl: '29fd7ed1', aop: '78b2287c', devcfg: 'f71df3a8' }
    const chain = catalog.bootChains.find((c) => Object.entries(starpilot).every(([name, prefix]) => c[name].startsWith(prefix)))
    expect(chain?.devices).toContain('mici')
  })
})
