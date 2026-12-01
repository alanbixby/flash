import { describe, expect, test } from 'vitest'

import config from '../config'
import { DeviceType, getAgnosVersions, getManifestUrl } from './manager'

// Device types reported over QDL
const COMMA_THREE = 32
const COMMA_3X = 33
const COMMA_FOUR = 34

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

  test('rejects versions the device does not support', () => {
    expect(getManifestUrl(COMMA_THREE, '14.3'), 'comma three is not supported after openpilot v0.10.0').toBeNull()
    expect(getManifestUrl(COMMA_FOUR, '14.3'), 'comma four is supported from openpilot v0.10.2').toBeNull()
    expect(getManifestUrl(COMMA_3X, '15.1'), 'openpilot v0.10.2 only shipped for comma four').toBeNull()
    expect(getManifestUrl(COMMA_3X, '1.0'), 'unknown version').toBeNull()
  })

  test('throws on unknown device types', () => {
    expect(() => getManifestUrl(99)).toThrow('Unknown device type 99')
  })
})

describe('getAgnosVersions', () => {
  test('only lists versions that support the comma four', () => {
    const versions = getAgnosVersions(DeviceType.COMMA_4).map((v) => v.version)
    expect(versions).toContain('15.1')
    expect(versions).not.toContain('14.3')
    expect(versions).not.toContain('12.8')
  })

  test('marks versions that dropped the comma three', () => {
    const labels = Object.fromEntries(getAgnosVersions(DeviceType.COMMA_3).map((v) => [v.version, v.label]))
    expect(labels['14.3']).toBe('AGNOS 14.3 (openpilot v0.10.1) – comma 3X only')
    expect(labels['12.8']).toBe('AGNOS 12.8 (openpilot v0.10.0)')
    expect(labels['15.1'], 'openpilot v0.10.2 only shipped for comma four').toBeUndefined()
  })
})
