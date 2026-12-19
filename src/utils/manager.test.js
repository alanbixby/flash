import { describe, expect, test, vi } from 'vitest'

import config from '../config'
import { DeviceType, getAgnosVersions, getManifestUrl } from './manager'

// A fixed catalog, since the real one is updated on a schedule
const catalog = vi.hoisted(() => ({
  nightly: [
    { version: '20.6', date: '2026-11-13', commit: '440c6684a480e1dffbfa0173fc1a7b95ee539ae0', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/440c6684a480e1dffbfa0173fc1a7b95ee539ae0/openpilot/common/hardware/comma/all-partitions.json' },
    { version: '18.4', date: '2026-06-02', commit: 'c87f613659fa6d6f3d25214d05bdb085e14312c0', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/c87f613659fa6d6f3d25214d05bdb085e14312c0/system/hardware/tici/all-partitions.json' },
    { version: '13', date: '2025-08-27', commit: 'ea6677c464f74b429ccb2dd4e367b1e6ef4a3cdd', devices: ['tizi'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/ea6677c464f74b429ccb2dd4e367b1e6ef4a3cdd/system/hardware/tici/all-partitions.json' },
  ],
  branches: [
    { fork: 'sunnypilot', name: 'release', repo: 'sunnypilot/sunnypilot', branch: 'release-mici', devices: ['mici'], version: '18.4' },
    { fork: 'sunnypilot', name: 'staging', repo: 'sunnypilot/sunnypilot', branch: 'staging', devices: ['tizi', 'mici'], version: '20.6' },
    { fork: 'sunnypilot', name: 'dev', repo: 'sunnypilot/sunnypilot', branch: 'dev', devices: ['tizi', 'mici'], version: '20.6' },
    { fork: 'sunnypilot', name: 'staging-tici', repo: 'sunnypilot/sunnypilot', branch: 'staging-tici', devices: ['tici'], version: '12.8' },
  ],
}))
vi.mock('../agnos-catalog.json', () => ({ default: catalog }))

// Device types reported over QDL
const COMMA_THREE = 32
const COMMA_3X = 33
const COMMA_FOUR = 34

const versions = (deviceType, all) => getAgnosVersions(deviceType, all).map((v) => v.version)
const byVersion = (deviceType, all) => Object.fromEntries(getAgnosVersions(deviceType, all).map((v) => [v.version, v]))

describe('getManifestUrl', () => {
  test('defaults to the latest release for each device', () => {
    expect(getManifestUrl(COMMA_THREE)).toBe(config.manifests.release_tici)
    expect(getManifestUrl(COMMA_3X)).toBe(config.manifests.release_tizi)
    expect(getManifestUrl(COMMA_FOUR, null)).toBe(config.manifests.release_mici)
    expect(getManifestUrl('33'), 'device type parsed as a string').toBe(config.manifests.release_tizi)
  })

  test('uses the openpilot release that shipped an older version', () => {
    expect(getManifestUrl(COMMA_THREE, '12.8')).toBe('https://raw.githubusercontent.com/commaai/openpilot/v0.10.0/system/hardware/tici/all-partitions.json')
    expect(getManifestUrl(COMMA_FOUR, '15.1')).toBe('https://raw.githubusercontent.com/commaai/openpilot/v0.10.2/system/hardware/tici/all-partitions.json')
  })

  test('uses the master commit that adopted a nightly build', () => {
    expect(getManifestUrl(COMMA_3X, '13')).toBe(catalog.nightly[2].manifest)
    expect(getManifestUrl(COMMA_FOUR, '18.4')).toBe(catalog.nightly[1].manifest)
  })

  test('pins AGNOS 20.8 to openpilot v1.0 for the 3X and four only', () => {
    const manifest = 'https://raw.githubusercontent.com/commaai/openpilot/v1.0/openpilot/common/hardware/comma/all-partitions.json'
    expect(getManifestUrl(COMMA_3X, '20.8')).toBe(manifest)
    expect(getManifestUrl(COMMA_FOUR, '20.8')).toBe(manifest)
    expect(getManifestUrl(COMMA_THREE, '20.8')).toBeNull()
    expect(getManifestUrl(COMMA_FOUR, '20.8-sunnypilot.1')).toBeNull()
  })

  test('rejects versions the device does not support', () => {
    expect(getManifestUrl(COMMA_THREE, '14.3'), 'comma three is not supported after openpilot v0.10.0').toBeNull()
    expect(getManifestUrl(COMMA_FOUR, '14.3'), 'comma four is supported from openpilot v0.10.2').toBeNull()
    expect(getManifestUrl(COMMA_3X, '15.1'), 'openpilot v0.10.2 only shipped for comma four').toBeNull()
    expect(getManifestUrl(COMMA_THREE, '13'), 'nightly build without comma three support').toBeNull()
    expect(getManifestUrl(COMMA_3X, '1.0'), 'unknown version').toBeNull()
  })

  test('throws on unknown device types', () => {
    expect(() => getManifestUrl(99)).toThrow('Unknown device type 99')
  })
})

describe('getAgnosVersions', () => {
  test('only lists versions that support the device, newest first', () => {
    expect(versions(DeviceType.COMMA_4, true)).toEqual(['20.8', '20.6', '19.9', '18.4', '18.3', '17.2', '16', '15.1'])
    expect(versions(DeviceType.COMMA_3)).not.toContain('15.1') // openpilot v0.10.2 only shipped for comma four
  })

  test('lists nightly builds only when a tracked branch uses them, unless all are requested', () => {
    expect(versions(DeviceType.COMMA_4)).toEqual(expect.arrayContaining(['20.6', '18.4']))
    expect(versions(DeviceType.COMMA_3)).toContain('20.6')
    expect(versions(DeviceType.COMMA_3), 'only a comma four branch uses 18.4').not.toContain('18.4')
    expect(versions(DeviceType.COMMA_3)).not.toContain('13')
    expect(versions(DeviceType.COMMA_3, true)).toEqual(expect.arrayContaining(['18.4', '13']))
  })

  test('labels releases, nightly builds and the tracked branches using them', () => {
    expect(byVersion(DeviceType.COMMA_4)['20.8'].label).toBe('20.8 (openpilot v1.0)')
    expect(byVersion(DeviceType.COMMA_4)['20.6'].label).toBe('20.6 (nightly, Nov 2026) · sunnypilot staging, dev')
    expect(byVersion(DeviceType.COMMA_4)['18.4'].label).toBe('18.4 (nightly, Jun 2026) · sunnypilot release')
    expect(byVersion(DeviceType.COMMA_3)['12.8'].label).toBe('12.8 (openpilot v0.10.0) · sunnypilot staging-tici')
    expect(byVersion(DeviceType.COMMA_3, true)['13'].label).toBe('13 (nightly, Aug 2025)')
  })

  test('groups the comma three/3X list by comma three support', () => {
    const comma3 = byVersion(DeviceType.COMMA_3, true)
    expect(comma3['14.3'].group).toBe('comma 3X only')
    expect(comma3['13'].group).toBe('comma 3X only')
    expect(comma3['12.8'].group).toBe('comma 3X and comma three')
    expect(byVersion(DeviceType.COMMA_4)['16'].group).toBeNull()
  })
})
