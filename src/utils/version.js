/**
 * Compare dotted AGNOS versions numerically, e.g. 18.1.3 < 18.4 < 19.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative if a is older than b, positive if newer, 0 if equal
 */
export function compareVersions(a, b) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0)
    if (diff) return diff
  }
  return 0
}
