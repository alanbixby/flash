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
  // comma four bootloaders (xbl) whose boot-logo panel init also sets the true black panel bit (FE05:2A = 01),
  // keyed by the stock xbl they replace. Every comma four AGNOS build so far ships one of these two stock images.
  // Built from the stock image by patch_xbl.py (true-black-prs/bootloader/tools); `hash` is the unpacked image's sha256.
  // Stock and patched images are all XBL_SIZE bytes.
  xblSize: 3282256,
  trueBlackXbl: {
    // AGNOS 18.1.1 and later
    e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb: {
      stockUrl: 'https://commadist.azureedge.net/agnosupdate/xbl-e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb.img.xz',
      hash: '33e1fbeb3514f0f43af8d93ed68e906cf0324ee075ad5a69d79b58037f49e166',
      url: '/true-black/xbl-33e1fbeb3514f0f43af8d93ed68e906cf0324ee075ad5a69d79b58037f49e166.img.xz',
    },
    // AGNOS 15.1 to 18.1
    dd45c0febdf0e022dab82ed0219370a86e8e6c0dfabfe29f3dab7eb1174d6bc6: {
      stockUrl: 'https://commadist.azureedge.net/agnosupdate/xbl-dd45c0febdf0e022dab82ed0219370a86e8e6c0dfabfe29f3dab7eb1174d6bc6.img.xz',
      hash: 'ea6fc8c1d1431939f62b76cc64989a33739da1eac91e4621eb58fb237fa1e155',
      url: '/true-black/xbl-ea6fc8c1d1431939f62b76cc64989a33739da1eac91e4621eb58fb237fa1e155.img.xz',
    },
  },
  loader: {
    url: 'https://raw.githubusercontent.com/commaai/flash/master/src/QDL/programmer.bin',
  },
}

export default config
