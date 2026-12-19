import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'

import Flash from './Flash'
import catalog from '../agnos-catalog.json'
import zadigFormThree from '../assets/zadig_form.png'
import zadigFormFour from '../assets/zadig_form_four.png'

// Fake device, downloads and telemetry so the wizard can run without hardware
const fake = vi.hoisted(() => ({
  isWindows: false,
  devices: 0, // flash managers created
  deviceType: 34, // comma four
  finishConnect: null,
  failConnect: null,
  getManifest: vi.fn(),
  resolveFork: vi.fn(),
  repairGpt: vi.fn(async () => true),
  eraseLun: vi.fn(async () => true),
}))

vi.mock('@commaai/qdl', () => ({
  qdlDevice: class {
    constructor() { fake.devices += 1 }
    connect() {
      return new Promise((resolve, reject) => {
        fake.finishConnect = resolve
        fake.failConnect = reject
      })
    }
    async getDeviceType() { return fake.deviceType }
    async getStorageInfo() {
      return { block_size: 4096, page_size: 4096, num_physical: 6, mem_type: 'UFS', prod_name: 'SDINDDH4-128G', manufacturer_id: 325, total_blocks: 29605888, serial_num: 123 }
    }
    repairGpt = fake.repairGpt
    async detectPartition() { return [true, 0, { start: 8n, sectors: 8192n }] }
    eraseLun = fake.eraseLun
  },
}))
vi.mock('@commaai/qdl/usblib', () => ({ usbClass: class {} }))
vi.mock('../utils/image', async () => {
  const { useEffect, useRef } = await import('react')
  const imageManager = {
    init: async () => {},
    // System images never finish downloading, so a test run stops right after erasing
    downloadImage: (image) => image.gpt ? Promise.resolve() : new Promise(() => {}),
    getImage: async () => new Blob(),
  }
  // Like the real hook, the ref is only filled in by an effect
  function useImageManager() {
    const ref = useRef()
    useEffect(() => { ref.current = imageManager }, [])
    return ref
  }
  return { useImageManager }
})
vi.mock('../utils/platform', () => ({ isLinux: false, get isWindows() { return fake.isWindows } }))
vi.mock('../utils/manifest', async (importOriginal) => ({ ...await importOriginal(), getManifest: fake.getManifest }))
vi.mock('../utils/fork', async (importOriginal) => ({ ...await importOriginal(), resolveFork: fake.resolveFork }))
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }))
vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }))

beforeEach(() => {
  fake.isWindows = false
  fake.devices = 0
  fake.deviceType = 34
  fake.finishConnect = fake.failConnect = null
  fake.getManifest.mockReset().mockResolvedValue([
    { name: 'gpt_main_0', size: 1, gpt: { lun: 0 } },
    { name: 'userdata_89', size: 1, gpt: null },
  ])
  fake.resolveFork.mockReset()
  fake.repairGpt.mockClear()
  fake.eraseLun.mockClear()
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('fetch', async () => ({ arrayBuffer: async () => new ArrayBuffer(0) }))
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true })
})

const click = (name) => fireEvent.click(screen.getByRole('button', { name }))
const chooseVersion = (version) => fireEvent.change(screen.getByLabelText('AGNOS version'), { target: { value: version } })
// The stepper also has a "Connect" step, so take the screen's own button
const clickConnect = () => fireEvent.click(screen.getAllByRole('button', { name: 'Connect' }).at(-1))

async function openDevicePicker(ui = <Flash />) {
  render(ui)
  await waitFor(() => expect(fake.devices).toBeGreaterThan(0)) // flash manager created
  await act(async () => {}) // and initialized
  click('Start')
}

function pickAndContinue(device, version) {
  click(device)
  if (version) chooseVersion(version)
  click('Next') // device picker
  click('Next') // connect instructions
}

test.each([
  [/comma three/, '05C6', zadigFormThree],
  [/comma four/, '3801', zadigFormFour],
])('shows the matching Zadig instructions and screenshot for %s on Windows', async (device, vendorId, screenshot) => {
  fake.isWindows = true
  await openDevicePicker()
  click(device)
  click('Next')
  expect(screen.getByText(vendorId)).toBeVisible()
  expect(screen.getByText('9008')).toBeVisible()
  expect(screen.getByRole('img', { name: /Zadig form/ })).toHaveAttribute('src', screenshot)
})

test('creates one flash manager per page load', async () => {
  await openDevicePicker(<StrictMode><Flash /></StrictMode>)
  pickAndContinue(/comma four/)
  expect(fake.devices).toBe(1)
})

test('cannot go back and change the version while connecting', async () => {
  await openDevicePicker()
  pickAndContinue(/comma four/, '15.1')
  clickConnect()
  await waitFor(() => expect(fake.finishConnect).toBeTypeOf('function'))

  expect(screen.getByRole('button', { name: 'Device' })).toBeDisabled()
  click('Device')
  expect(screen.queryByText('Which device are you flashing?')).toBeNull()

  await act(async () => fake.finishConnect())
  await waitFor(() => expect(fake.eraseLun).toHaveBeenCalledTimes(6))
  expect(fake.getManifest).toHaveBeenCalledWith(expect.stringContaining('/v0.10.2/'))
  expect(screen.getByText('· AGNOS 15.1')).toBeVisible()
})

test('can change the version after cancelling the USB device picker', async () => {
  await openDevicePicker()
  pickAndContinue(/comma four/, '15.1')
  clickConnect()
  await act(async () => fake.failConnect(new DOMException('No device selected', 'NotFoundError')))

  click('Device')
  pickAndContinue(/comma four/, '18.3')
  clickConnect()
  await act(async () => fake.finishConnect())
  await waitFor(() => expect(fake.eraseLun).toHaveBeenCalledTimes(6))
  expect(fake.getManifest).toHaveBeenCalledTimes(1)
  expect(fake.getManifest).toHaveBeenCalledWith(expect.stringContaining('/v0.11.1/'))
})

test('stops before writing anything if a different device is connected', async () => {
  fake.deviceType = 33 // comma 3X
  await openDevicePicker()
  pickAndContinue(/comma four/, '18.3') // 18.3 supports both
  clickConnect()
  await act(async () => fake.finishConnect())

  expect(await screen.findByText('Wrong device')).toBeVisible()
  expect(fake.getManifest).not.toHaveBeenCalled()
  expect(fake.repairGpt).not.toHaveBeenCalled()
  expect(fake.eraseLun).not.toHaveBeenCalled()
})

test('stops before writing anything if the device does not support the version', async () => {
  fake.deviceType = 32 // comma three
  await openDevicePicker()
  pickAndContinue(/comma three/, '14.3') // comma 3X only
  clickConnect()
  await act(async () => fake.finishConnect())

  expect(await screen.findByText('Version not supported')).toBeVisible()
  expect(fake.getManifest).not.toHaveBeenCalled()
  expect(fake.repairGpt).not.toHaveBeenCalled()
  expect(fake.eraseLun).not.toHaveBeenCalled()
})

test('stops before writing anything if the manifest has no userdata image for the device', async () => {
  fake.getManifest.mockResolvedValue([
    { name: 'gpt_main_0', size: 1, gpt: { lun: 0 } },
    { name: 'userdata_30', size: 1, gpt: null },
  ])
  await openDevicePicker()
  pickAndContinue(/comma four/)
  clickConnect()
  await act(async () => fake.finishConnect())

  expect(await screen.findByText('Version not supported')).toBeVisible()
  expect(fake.repairGpt).not.toHaveBeenCalled()
  expect(fake.eraseLun).not.toHaveBeenCalled()
})

test('does not count a partition table image as the userdata image', async () => {
  fake.getManifest.mockResolvedValue([
    { name: 'gpt_main_0', size: 1, gpt: { lun: 0 } },
    { name: 'userdata_89', size: 1, gpt: { lun: 1 } },
  ])
  await openDevicePicker()
  pickAndContinue(/comma four/)
  clickConnect()
  await act(async () => fake.finishConnect())

  expect(await screen.findByText('Version not supported')).toBeVisible()
  expect(fake.repairGpt).not.toHaveBeenCalled()
  expect(fake.eraseLun).not.toHaveBeenCalled()
})

test('keeps the attempted version in the debug report after a failed connection', async () => {
  await openDevicePicker()
  pickAndContinue(/comma four/, '15.1')
  clickConnect()
  await act(async () => fake.failConnect(new Error('USB transfer failed')))
  expect(await screen.findByText('Lost connection')).toBeVisible()

  expect(screen.getByRole('button', { name: 'Device' })).toBeDisabled()
  click('Device')
  expect(document.querySelector('pre').textContent).toContain('**AGNOS:** 15.1')
})

test('switching device keeps a version both support and drops one it does not', async () => {
  await openDevicePicker()
  click(/comma three/)
  chooseVersion('18.3')
  click(/comma four/)
  expect(screen.getByLabelText('AGNOS version')).toHaveValue('18.3')

  click(/comma three/)
  chooseVersion('12.8')
  click(/comma four/)
  expect(screen.getByLabelText('AGNOS version')).toHaveValue('')
})

// StarPilot's boot chain, which comma shipped for the comma four
const STARPILOT_CHAIN = catalog.bootChains.find((chain) => chain.devices.includes('mici') && chain.abl.startsWith('29fd7ed1'))
function forkBranch(chain = STARPILOT_CHAIN) {
  const image = (name, extra = {}) => ({ name, size: 1, sparse: false, has_ab: false, hash_raw: 'a'.repeat(64), url: `https://x/${name}.img.xz`, ...extra })
  return {
    host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'stable', commit: '7e622f1f01ca49817ef128b9b7545f2ca604b1d5', version: '20.6.1',
    manifestUrl: 'https://gitlab.com/x/all-partitions.json',
    images: [
      image('gpt_main_0', { gpt: { lun: 0 } }),
      ...['xbl', 'xbl_config', 'abl', 'aop', 'devcfg'].map((name) => image(name, { hash_raw: chain[name], has_ab: true })),
      image('userdata_89'),
    ],
  }
}
const typeFork = (value) => fireEvent.change(screen.getByLabelText('Fork branch'), { target: { value } })

test("flashes the AGNOS a fork branch runs, instead of a listed version", async () => {
  fake.resolveFork.mockResolvedValue(forkBranch())
  await openDevicePicker()
  click(/comma four/)
  typeFork('gitlab.com/StarPilotHQ/starpilot@stable')
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled() // not checked yet
  click('Check')
  expect(await screen.findByText(/runs AGNOS 20\.6\.1\. Flashes that version \(commit 7e622f1\)/)).toBeVisible()
  expect(fake.resolveFork).toHaveBeenCalledWith({ host: 'gitlab', repo: 'StarPilotHQ/starpilot', branch: 'stable' })
  expect(screen.getByLabelText('AGNOS version')).toBeDisabled()

  click('Next') // device picker
  click('Next') // connect instructions
  clickConnect()
  await act(async () => fake.finishConnect())
  await waitFor(() => expect(fake.eraseLun).toHaveBeenCalledTimes(6))
  expect(fake.getManifest).not.toHaveBeenCalled()
  expect(screen.getByText('· AGNOS 20.6.1 (StarPilotHQ/starpilot@stable)')).toBeVisible()
})

test("won't continue with a fork whose bootloaders comma never shipped for the device", async () => {
  fake.resolveFork.mockResolvedValue(forkBranch({ ...STARPILOT_CHAIN, abl: 'f'.repeat(64) }))
  await openDevicePicker()
  click(/comma four/)
  typeFork('gitlab.com/StarPilotHQ/starpilot@stable')
  click('Check')
  expect(await screen.findByText(/bootloaders aren't ones comma shipped for this device/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
})

test('shows why a fork branch could not be read, and editing it needs a new check', async () => {
  fake.resolveFork.mockRejectedValue(new Error("Can't find branch nope in StarPilotHQ/starpilot (it must be public)"))
  await openDevicePicker()
  click(/comma four/)
  typeFork('gitlab.com/StarPilotHQ/starpilot@nope')
  click('Check')
  expect(await screen.findByText(/Can't find branch nope/)).toBeVisible()

  fake.resolveFork.mockResolvedValue(forkBranch())
  typeFork('gitlab.com/StarPilotHQ/starpilot@stable')
  expect(screen.getByText(/Press Check/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
})
