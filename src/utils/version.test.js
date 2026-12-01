import { expect, test } from 'vitest'

import { compareVersions } from './version'

test('compares AGNOS versions numerically', () => {
  expect(compareVersions('18.1.3', '18.4')).toBeLessThan(0)
  expect(compareVersions('11.10', '11.11')).toBeLessThan(0)
  expect(compareVersions('11.10', '11.9')).toBeGreaterThan(0)
  expect(compareVersions('20', '19.9')).toBeGreaterThan(0)
  expect(compareVersions('19', '19.0')).toBe(0)
})
