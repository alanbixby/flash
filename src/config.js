import templates from './true-black-templates.json' with { type: 'json' }

const config = {
  manifests: {
    release_mici: 'https://raw.githubusercontent.com/commaai/openpilot/release-mici/openpilot/common/hardware/comma/all-partitions.json',
    release_tizi: 'https://raw.githubusercontent.com/commaai/openpilot/release-tizi/openpilot/common/hardware/comma/all-partitions.json',
    release_tici: 'https://raw.githubusercontent.com/commaai/openpilot/release-tici/system/hardware/tici/all-partitions.json',
  },
  // AGNOS versions that can be selected explicitly, newest first.
  // Each is pinned to the openpilot release that shipped it, and lists the devices that release supports
  // (tici = comma three, tizi = comma 3X, mici = comma four).
  agnosVersions: [
    { version: '20.8', openpilot: 'v1.0', devices: ['tizi', 'mici'], manifest: 'https://raw.githubusercontent.com/commaai/openpilot/v1.0/openpilot/common/hardware/comma/all-partitions.json' },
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
  // Suggestions for the device picker's fork branch field (any public GitHub or GitLab branch works)
  forkPresets: [
    { name: 'StarPilot stable', source: 'gitlab.com/StarPilotHQ/starpilot@stable' },
    { name: 'StarPilot testing', source: 'gitlab.com/StarPilotHQ/starpilot@testing' },
    { name: 'sunnypilot staging', source: 'sunnypilot/sunnypilot@staging' },
    { name: 'sunnypilot dev', source: 'sunnypilot/sunnypilot@dev' },
  ],
  // The catalog updater labels comma builds used by these branches in the AGNOS picker.
  trackedBranches: [
    { fork: 'sunnypilot', name: 'release', repo: 'sunnypilot/sunnypilot', branch: 'release-tizi', devices: ['tizi'] },
    { fork: 'sunnypilot', name: 'release', repo: 'sunnypilot/sunnypilot', branch: 'release-mici', devices: ['mici'] },
    { fork: 'sunnypilot', name: 'staging', repo: 'sunnypilot/sunnypilot', branch: 'staging', devices: ['tizi', 'mici'] },
    { fork: 'sunnypilot', name: 'dev', repo: 'sunnypilot/sunnypilot', branch: 'dev', devices: ['tizi', 'mici'] },
    { fork: 'sunnypilot', name: 'staging-tici', repo: 'sunnypilot/sunnypilot', branch: 'staging-tici', devices: ['tici'] },
  ],
  // comma four bootloaders (xbl) that apply true black from the boot logo on, keyed by the stock xbl they replace
  // (every comma four AGNOS ships one of these). `size` is the stock image's size in bytes, which its variants share.
  // Variants, built from the stock image by scripts/patch-true-black-xbl.py (`hash` is the unpacked image's sha256):
  // - comma (--comma): FE05:05 (OVSSDEF) = 00 in the boot-logo panel init, comma's own fix from AGNOS 20.7.
  // - bxb: the panel bit FE05:2A = 01, plus IBB DC41 = 0x95 (-3.5 V) while the panel rails are still off.
  // - o03 to o23 (--ovss): comma's register with another value, FE05:05 = 03 to 23 (-5.2 V to -2.0 V, the panel's
  //   range; OVSS_PULSES in src/utils/true-black.js). Not stored one by one: each is derived in the browser from its
  //   family's template (true-black-templates.json, built by --ovss 14 --template) and checked against its own hash.
  //   On AGNOS 20.7 and later the value of comma's own write is changed in place.
  trueBlackXbl: {
    // AGNOS 20.7 and later: comma's xbl already has comma's fix; no bxb build
    f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729: {
      size: 3281232,
      stockUrl: 'https://commadist.azureedge.net/agnosupdate/xbl-f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729.img.xz',
      variants: {
        comma: { hash: 'f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729', url: 'https://commadist.azureedge.net/agnosupdate/xbl-f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729.img.xz' },
      },
    },
    // AGNOS 18.1.1 to 20.6.1
    e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb: {
      size: 3282256,
      stockUrl: 'https://commadist.azureedge.net/agnosupdate/xbl-e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb.img.xz',
      variants: {
        comma: { hash: 'f03e27916d00450d040d76cc59a130f53fc02f5a86fca057cef4c2aae27b78fb', url: '/true-black/xbl-f03e27916d00450d040d76cc59a130f53fc02f5a86fca057cef4c2aae27b78fb.img.xz' },
        bxb: { hash: 'e834ca61547125c48c702935c861869b1b2e794f1c96f8d6d5fce46433e1b510', url: '/true-black/xbl-e834ca61547125c48c702935c861869b1b2e794f1c96f8d6d5fce46433e1b510.img.xz' },
      },
    },
    // AGNOS 15.1 to 18.1
    dd45c0febdf0e022dab82ed0219370a86e8e6c0dfabfe29f3dab7eb1174d6bc6: {
      size: 3282256,
      stockUrl: 'https://commadist.azureedge.net/agnosupdate/xbl-dd45c0febdf0e022dab82ed0219370a86e8e6c0dfabfe29f3dab7eb1174d6bc6.img.xz',
      variants: {
        comma: { hash: '51e4a29b902df27d894d25dfc1c3743627c6034ce0b29426caaadf92ad079f35', url: '/true-black/xbl-51e4a29b902df27d894d25dfc1c3743627c6034ce0b29426caaadf92ad079f35.img.xz' },
        bxb: { hash: 'bc2a8c5fcaec4f610234f5f3244e44beb04f1e79427b696ce3c1abfa510ec533', url: '/true-black/xbl-bc2a8c5fcaec4f610234f5f3244e44beb04f1e79427b696ce3c1abfa510ec533.img.xz' },
      },
    },
  },
  loader: {
    url: 'https://raw.githubusercontent.com/commaai/flash/master/src/QDL/programmer.bin',
  },
}

// Custom voltage variants, derived from each family's template
for (const [stock, { values, ...template }] of Object.entries(templates)) {
  for (const [variant, { hash, crc }] of Object.entries(values)) {
    config.trueBlackXbl[stock].variants[variant] = { hash, url: template.url, template: { ...template, crc, digits: variant.slice(1).toUpperCase() } }
  }
}

export default config
