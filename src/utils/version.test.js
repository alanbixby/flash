import { expect, test } from 'vitest'

import { compareVersions, parseAgnosVersion } from './version'

test('reads only literal AGNOS pins from launch_env.sh and preserves fork suffixes', () => {
  expect(parseAgnosVersion('if [ -z "$AGNOS_VERSION" ]; then\n  export AGNOS_VERSION="20.6.1"\nfi')).toBe('20.6.1')
  expect(parseAgnosVersion("export AGNOS_VERSION='19.9'")).toBe('19.9')
  expect(parseAgnosVersion('export AGNOS_VERSION=18.4')).toBe('18.4')
  expect(parseAgnosVersion('export AGNOS_VERSION="20.8-sunnypilot.1"')).toBe('20.8-sunnypilot.1')
  expect(parseAgnosVersion('export AGNOS_VERSION="20.8-$FORK.1"')).toBeNull()
  expect(parseAgnosVersion('export AGNOS_VERSION="20.8-sunnypilot."')).toBeNull()
  expect(parseAgnosVersion('export AGNOS_VERSION="20.8-sunnypilot.1')).toBeNull()
  expect(parseAgnosVersion('export AGNOS_VERSION="$(< /VERSION)"')).toBeNull()
  expect(parseAgnosVersion(null)).toBeNull()
})

test('compares AGNOS versions numerically', () => {
  expect(compareVersions('18.1.3', '18.4')).toBeLessThan(0)
  expect(compareVersions('11.10', '11.11')).toBeLessThan(0)
  expect(compareVersions('11.10', '11.9')).toBeGreaterThan(0)
  expect(compareVersions('20', '19.9')).toBeGreaterThan(0)
  expect(compareVersions('19', '19.0')).toBe(0)
  expect(compareVersions('20.8-sunnypilot.1', '20.7')).toBeGreaterThan(0)
  expect(compareVersions('20.8-sunnypilot.1', '20.8.1')).toBeLessThan(0)
})
