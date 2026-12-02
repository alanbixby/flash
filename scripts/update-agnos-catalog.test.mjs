import { describe, expect, test } from 'vitest'

import { bootChains, parseAgnosVersion, sameImages, supportedDevices, versionTimeline } from './update-agnos-catalog.mjs'

test('reads AGNOS_VERSION from launch_env.sh', () => {
  expect(parseAgnosVersion('if [ -z "$AGNOS_VERSION" ]; then\n  export AGNOS_VERSION="18.4"\nfi')).toBe('18.4')
  expect(parseAgnosVersion('export AGNOS_VERSION="$(tr -d \'\\n\\r\' < /VERSION)"'), 'whatever is installed').toBeNull()
  expect(parseAgnosVersion(null)).toBeNull()
})

describe('versionTimeline', () => {
  const commit = (version, sha) => ({ version, sha, date: '2026-01-01' })

  test('keeps the first commit that adopted each version', () => {
    const timeline = versionTimeline([commit('19.8', 'a'), commit('19.9', 'b'), commit('19.9', 'c'), commit('20.1', 'd')])
    expect(timeline.map((c) => [c.version, c.sha])).toEqual([['19.8', 'a'], ['19.9', 'b'], ['20.1', 'd']])
  })

  test('drops reverted versions', () => {
    const timeline = versionTimeline([commit('19.9', 'a'), commit('20', 'b'), commit('19.9', 'c'), commit('20.1', 'd')])
    expect(timeline.map((c) => c.version)).toEqual(['19.9', '20.1'])
  })

  test('uses the commit that re-landed a reverted version', () => {
    const timeline = versionTimeline([commit('19.9', 'a'), commit('20', 'b'), commit('19.9', 'c'), commit('20', 'd')])
    expect(timeline.map((c) => [c.version, c.sha])).toEqual([['19.9', 'a'], ['20', 'd']])
  })
})

test('limits nightly builds to the devices AGNOS supported at that version', () => {
  const all = ['userdata_30', 'userdata_89', 'userdata_90']
  expect(supportedDevices('12.7', all)).toEqual(['tici', 'tizi'])
  expect(supportedDevices('13', all)).toEqual(['tizi'])
  expect(supportedDevices('15', all)).toEqual(['tizi'])
  expect(supportedDevices('18.4', all)).toEqual(['tizi', 'mici'])
  expect(supportedDevices('12.7', ['userdata_89', 'userdata_90']), 'no comma three userdata image').toEqual(['tizi'])
})

test('compares agnos.json manifests by their images', () => {
  const a = [{ name: 'boot', url: 'https://x/boot-1.img.xz' }, { name: 'system', url: 'https://x/system-1.img.xz' }]
  expect(sameImages(a, [...a].reverse())).toBe(true)
  expect(sameImages(a, [a[0], { name: 'system', url: 'https://x/system-2.img.xz' }])).toBe(false)
})

test('collects the distinct boot chains with the devices they shipped for', () => {
  const agnos = (abl) => ['xbl', 'xbl_config', 'abl', 'aop', 'devcfg', 'boot']
    .map((name) => ({ name, hash_raw: (name === 'abl' ? abl : name === 'boot' ? 'b' : 'c').repeat(64) }))
  const chains = bootChains([
    { devices: ['tizi'], agnos: agnos('1') },
    { devices: ['mici'], agnos: agnos('1') },
    { devices: ['mici'], agnos: agnos('2') },
    { devices: ['tizi'], agnos: agnos('1').filter((image) => image.name !== 'aop') },
  ])
  expect(chains).toEqual([
    { devices: ['mici', 'tizi'], xbl: 'c'.repeat(64), xbl_config: 'c'.repeat(64), abl: '1'.repeat(64), aop: 'c'.repeat(64), devcfg: 'c'.repeat(64) },
    { devices: ['mici'], xbl: 'c'.repeat(64), xbl_config: 'c'.repeat(64), abl: '2'.repeat(64), aop: 'c'.repeat(64), devcfg: 'c'.repeat(64) },
  ])
})
