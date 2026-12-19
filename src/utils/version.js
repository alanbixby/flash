/** Read a literal pin from launch_env.sh, preserving fork build names such as 20.8-sunnypilot.1. */
export function parseAgnosVersion(launchEnv) {
  const version = launchEnv?.match(/^\s*export AGNOS_VERSION=(["']?)([^"'\s]+)\1\s*$/m)?.[2]
  return /^\d+(?:\.\d+)*(?:-[a-zA-Z][a-zA-Z0-9]*(?:[.-][a-zA-Z0-9]+)*)?$/.test(version ?? '') ? version : null
}

/**
 * Compare numeric AGNOS bases, e.g. 18.1.3 < 18.4 < 19. A fork suffix labels a
 * distinct build, so compare full version strings when identifying an image.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative if a is older than b, positive if newer, 0 if equal
 */
export function compareVersions(a, b) {
  const x = a.split('-')[0].split('.').map(Number)
  const y = b.split('-')[0].split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0)
    if (diff) return diff
  }
  return 0
}
