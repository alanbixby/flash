const config = {
  manifests: {
    release_mici: 'https://raw.githubusercontent.com/commaai/openpilot/release-mici/openpilot/common/hardware/comma/all-partitions.json',
    release_tizi: 'https://raw.githubusercontent.com/commaai/openpilot/release-tizi/openpilot/common/hardware/comma/all-partitions.json',
    release_tici: 'https://raw.githubusercontent.com/commaai/openpilot/release-tici/system/hardware/tici/all-partitions.json',
  },
  // Older AGNOS versions that can be flashed instead of the latest release, newest first.
  // Each is pinned to the openpilot release that shipped it, and lists the devices that release supports
  // (tici = comma three, tizi = comma 3X, mici = comma four).
  agnosVersions: [
    { version: '19.9', openpilot: 'v0.11.2', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.11.2/openpilot/common/hardware/comma/all-partitions.json' },
    { version: '18.3', openpilot: 'v0.11.1', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.11.1/system/hardware/tici/all-partitions.json' },
    { version: '17.2', openpilot: 'v0.11.0', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.11.0/system/hardware/tici/all-partitions.json' },
    { version: '16', openpilot: 'v0.10.3', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.10.3/system/hardware/tici/all-partitions.json' },
    { version: '15.1', openpilot: 'v0.10.2', devices: ['mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.10.2/system/hardware/tici/all-partitions.json' },
    { version: '14.3', openpilot: 'v0.10.1', devices: ['tizi'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.10.1/system/hardware/tici/all-partitions.json' },
    { version: '12.8', openpilot: 'v0.10.0', devices: ['tici', 'tizi'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.10.0/system/hardware/tici/all-partitions.json' },
    { version: '12.3', openpilot: 'v0.9.9', devices: ['tici', 'tizi'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.9.9/system/hardware/tici/all-partitions.json' },
    { version: '11.11', openpilot: 'v0.9.8', devices: ['tici', 'tizi'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v0.9.8/system/hardware/tici/all-partitions.json' },
  ],
  // Fork branches whose AGNOS version is shown next to that version in the picker, for the picker
  // options covering `devices`. scripts/update-agnos-catalog.mjs looks the versions up on a schedule.
  trackedBranches: [
    { fork: 'sunnypilot', name: 'release', repo: 'sunnypilot/sunnypilot', branch: 'release-tizi', devices: ['tizi'] },
    { fork: 'sunnypilot', name: 'release', repo: 'sunnypilot/sunnypilot', branch: 'release-mici', devices: ['mici'] },
    { fork: 'sunnypilot', name: 'staging', repo: 'sunnypilot/sunnypilot', branch: 'staging', devices: ['tizi', 'mici'] },
    { fork: 'sunnypilot', name: 'dev', repo: 'sunnypilot/sunnypilot', branch: 'dev', devices: ['tizi', 'mici'] },
    { fork: 'sunnypilot', name: 'release-tici', repo: 'sunnypilot/sunnypilot', branch: 'release-tici', devices: ['tici'] },
    { fork: 'sunnypilot', name: 'staging-tici', repo: 'sunnypilot/sunnypilot', branch: 'staging-tici', devices: ['tici'] },
  ],
  loader: {
    url: 'https://raw.githubusercontent.com/commaai/flash/master/src/QDL/programmer.bin',
  },
}

export default config
