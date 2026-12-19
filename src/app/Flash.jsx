import { Fragment, useEffect, useRef, useState } from 'react'

import { FlashManager, StepCode, ErrorCode, DeviceType, PICKER_DEVICES, getAgnosVersions } from '../utils/manager'
import { isKnownBootChain, parseForkSource, resolveFork } from '../utils/fork'
import { useImageManager } from '../utils/image'
import { isLinux, isWindows } from '../utils/platform'
import { DEFAULT_OVSS, OVSS_PULSES, RECOMMENDED_OVSS, ovssVariant, ovssVolts, variantOvss } from '../utils/true-black'
import config from '../config'

import comma from '../assets/comma.svg'
import bolt from '../assets/bolt.svg'
import cable from '../assets/cable.svg'
import deviceExclamation from '../assets/device_exclamation_c3.svg'
import deviceQuestion from '../assets/device_question_c3.svg'
import done from '../assets/done.svg'
import exclamation from '../assets/exclamation.svg'
import systemUpdate from '../assets/system_update_c3.svg'
import qdlPortsThree from '../assets/qdl-ports-three.svg'
import qdlPortsFour from '../assets/qdl-ports-four.svg'
import zadigCreateNewDevice from '../assets/zadig_create_new_device.png'
import zadigFormThree from '../assets/zadig_form.png'
import zadigFormFour from '../assets/zadig_form_four.png'
import comma3XProduct from '../assets/comma3X.webp'
import comma4Product from '../assets/four_screen_on.webp'

// All images that need to be preloaded
const preloadImages = [
  comma, bolt, cable, deviceExclamation, deviceQuestion, done, exclamation,
  systemUpdate, qdlPortsThree, qdlPortsFour, zadigCreateNewDevice, zadigFormThree, zadigFormFour,
  comma3XProduct, comma4Product
]

// Hidden preload component - renders all images offscreen so they're decoded and ready
function ImagePreloader() {
  return (
    <div style={{ position: 'absolute', left: -9999, top: -9999, visibility: 'hidden' }}>
      {preloadImages.map((src) => (
        <img key={src} src={src} alt="" />
      ))}
    </div>
  )
}

// Capture console logs for debug reports and telemetry
const consoleLogs = []
const MAX_LOGS = 500
const originalConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug }
;['log', 'warn', 'error', 'info', 'debug'].forEach(level => {
  console[level] = (...args) => {
    consoleLogs.push({ level, time: new Date().toISOString(), message: args.map(a => a instanceof Error ? (a.stack || a.message) : typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ') })
    if (consoleLogs.length > MAX_LOGS) consoleLogs.shift()
    originalConsole[level]?.(...args)
  }
})

// Debug info component for error reporting
function DebugInfo({ error, step, selectedDevice, agnosVersion, fork, trueBlack, bootloaderOnly, patchKernel, serial, message, onClose }) {
  const [copied, setCopied] = useState(false)

  const getDebugReport = () => {
    const deviceName = selectedDevice === DeviceType.COMMA_4 ? 'comma four' : selectedDevice === DeviceType.COMMA_3 ? 'comma 3/3X' : 'unknown'
    const errorName = Object.keys(ErrorCode).find(k => ErrorCode[k] === error) || 'UNKNOWN'
    const stepName = Object.keys(StepCode).find(k => StepCode[k] === step) || 'UNKNOWN'

    // Get detailed OS info
    const ua = navigator.userAgent
    let os = 'Unknown'
    if (ua.includes('Windows NT 10.0')) os = 'Windows 10/11'
    else if (ua.includes('Windows NT 6.3')) os = 'Windows 8.1'
    else if (ua.includes('Windows NT 6.2')) os = 'Windows 8'
    else if (ua.includes('Windows NT 6.1')) os = 'Windows 7'
    else if (ua.includes('Mac OS X')) {
      const match = ua.match(/Mac OS X (\d+[._]\d+[._]?\d*)/)
      os = match ? `macOS ${match[1].replace(/_/g, '.')}` : 'macOS'
    } else if (ua.includes('Linux')) {
      os = 'Linux'
      if (ua.includes('Ubuntu')) os += ' (Ubuntu)'
      else if (ua.includes('Fedora')) os += ' (Fedora)'
      else if (ua.includes('Debian')) os += ' (Debian)'
    } else if (ua.includes('CrOS')) os = 'ChromeOS'

    // Detect sandboxed browsers
    const sandboxHints = []
    if (ua.includes('snap')) sandboxHints.push('Snap')
    if (ua.includes('Flatpak')) sandboxHints.push('Flatpak')
    if (navigator.userAgentData?.brands?.some(b => b.brand.includes('snap'))) sandboxHints.push('Snap')
    // Snap Chrome often has restricted /dev access which breaks WebUSB
    if (isLinux && !navigator.usb) sandboxHints.push('WebUSB unavailable - possibly sandboxed')
    const sandbox = sandboxHints.length ? sandboxHints.join(', ') : 'None detected'

    return `## Bug Report - flash.bxb.gg (unofficial build of flash.comma.ai)

**Device:** ${deviceName}
**AGNOS:** ${bootloaderOnly ? `installed (bootloader only${patchKernel ? ', kernel patched' : ''})` : fork ? `${fork.version} from ${fork.host} ${fork.repo}@${fork.branch} (${fork.commit.slice(0, 7)})` : agnosVersion || 'latest'}${trueBlack ? ` (true black bootloader: ${trueBlackLabel(trueBlack)}, ${trueBlack})` : ''}
**Serial:** ${serial || 'N/A'}
**Error:** ${errorName}
**Step:** ${stepName}
**Last Message:** ${message || 'N/A'}

**OS:** ${os}
**Sandbox:** ${sandbox}
**Browser:** ${navigator.userAgent}
**URL:** ${window.location.href}
**Time:** ${new Date().toISOString()}

<details>
<summary>Console Logs</summary>

\`\`\`
${consoleLogs.slice(-30).map(l => `[${l.time}] [${l.level}] ${l.message}`).join('\n')}
\`\`\`

</details>
`
  }

  const handleCopy = () => {
    navigator.clipboard.writeText(getDebugReport())
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="mt-6 w-full max-w-xl mx-4 p-4 bg-gray-100 rounded-lg text-left text-sm overflow-hidden">
      <div className="flex justify-between items-start mb-3 gap-2">
        <p className="text-gray-600 text-sm">
          Copy this debug info and paste it in{' '}
          <a href="https://discord.comma.ai" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">Discord</a>
          {' '}or{' '}
          <a href="https://github.com/alanbixby/flash/issues/new" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">GitHub Issues</a>.
        </p>
        {onClose && (
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 flex-shrink-0"
            title="Hide debug info"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
      <pre className="bg-[#111827] text-[#f3f4f6] p-3 rounded text-xs overflow-x-auto max-h-32 sm:max-h-48 font-mono debug-scrollbar whitespace-pre-wrap break-all">
        {getDebugReport()}
      </pre>
      <button
        onClick={handleCopy}
        className="mt-3 px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm rounded transition-colors"
      >
        {copied ? 'Copied!' : 'Copy Debug Info'}
      </button>
    </div>
  )
}


const steps = {
  [StepCode.INITIALIZING]: {
    status: 'Initializing...',
    bgColor: 'bg-gray-400',
    icon: bolt,
  },
  [StepCode.READY]: {
    // Landing page - handled separately
  },
  [StepCode.DEVICE_PICKER]: {
    // Device picker - handled separately
  },
  [StepCode.CONNECTING]: {
    status: 'Waiting for connection',
    description: 'Follow the instructions to connect your device to your computer',
    bgColor: 'bg-yellow-500',
    icon: cable,
  },
  [StepCode.REPAIR_PARTITION_TABLES]: {
    status: 'Repairing partition tables...',
    description: 'Do not unplug your device until the process is complete',
    bgColor: 'bg-lime-400',
    icon: systemUpdate,
  },
  [StepCode.ERASE_DEVICE]: {
    status: 'Erasing device...',
    description: 'Do not unplug your device until the process is complete',
    bgColor: 'bg-lime-400',
    icon: systemUpdate,
  },
  [StepCode.FLASH_SYSTEM]: {
    status: 'Flashing device...',
    description: 'Do not unplug your device until the process is complete',
    bgColor: 'bg-lime-400',
    icon: systemUpdate,
  },
  [StepCode.FINALIZING]: {
    status: 'Finalizing...',
    description: 'Do not unplug your device until the process is complete',
    bgColor: 'bg-lime-400',
    icon: systemUpdate,
  },
  [StepCode.DONE]: {
    status: 'Done',
    description: 'Your device was flashed successfully!',
    bgColor: 'bg-green-500',
    icon: done,
  },
}

const errors = {
  [ErrorCode.UNKNOWN]: {
    status: 'Unknown error',
    description: 'An unknown error has occurred. Unplug your device, restart your browser and try again.',
    bgColor: 'bg-yellow-500',
    icon: exclamation,
  },
  [ErrorCode.REQUIREMENTS_NOT_MET]: {
    status: 'Unsupported Browser',
    description: (
      <>
        This browser doesn&apos;t support WebUSB. Please use a compatible browser like{' '}
        <a href="https://www.google.com/chrome/" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline font-semibold">
          Google Chrome
        </a>.
      </>
    ),
    hideRetry: true,
  },
  [ErrorCode.STORAGE_SPACE]: {
    description: 'Your system does not have enough space available to download the OS images. Your browser may be restricting' +
      ' the available space if you are in a private, incognito or guest session.',
    hideRetry: true,
  },
  [ErrorCode.UNRECOGNIZED_DEVICE]: {
    status: 'Unrecognized device',
    description: 'The device connected to your computer is not supported. Try using a different cable, USB port, or computer.',
    bgColor: 'bg-yellow-500',
    icon: deviceQuestion,
    showDiscordHelp: true,
  },
  [ErrorCode.LOST_CONNECTION]: {
    status: 'Lost connection',
    description: 'The connection to your device was lost. Unplug your device and try again.',
    icon: cable,
  },
  [ErrorCode.REPAIR_PARTITION_TABLES_FAILED]: {
    status: 'Repairing partition tables failed',
    description: 'Your device\'s partition tables could not be repaired. Try using a different cable, USB port, or computer.',
    icon: deviceExclamation,
    showDiscordHelp: true,
  },
  [ErrorCode.ERASE_FAILED]: {
    status: 'Erase failed',
    description: 'The device could not be erased. Try using a different cable, USB port, or computer.',
    icon: deviceExclamation,
    showDiscordHelp: true,
  },
  [ErrorCode.FLASH_SYSTEM_FAILED]: {
    status: 'Flash failed',
    description: 'Try using a different cable, USB port, browser, or computer.',
    icon: deviceExclamation,
    showDiscordHelp: true,
  },
  [ErrorCode.INCOMPATIBLE_VERSION]: {
    status: 'Version not supported',
    description: 'The selected AGNOS version does not support this device. Unplug your device and try again with a different version.',
    icon: deviceExclamation,
  },
  [ErrorCode.WRONG_DEVICE]: {
    status: 'Wrong device',
    description: 'The connected device is not the one you selected. Unplug your device and start over, choosing the device you are flashing.',
    icon: deviceQuestion,
  },
  [ErrorCode.FORK_BOOT_CHAIN]: {
    status: 'Fork not supported on this device',
    description: "This fork's AGNOS uses bootloaders comma never shipped for this device, so it may not start. Nothing was written. Unplug your device and start over with a different branch or AGNOS version.",
    icon: deviceExclamation,
  },
  [ErrorCode.BOOT_WRITE_FAILED]: {
    status: 'Kernel write failed',
    description: 'Writing a boot image failed and the original could not be written back, so the device may not boot. Unplug it, put it back in QDL mode, and flash AGNOS again (not bootloader only) to restore it.',
    icon: deviceExclamation,
    showDiscordHelp: true,
  },
  [ErrorCode.BOOT_PATCH_UNAVAILABLE]: {
    status: "Can't patch the installed kernel",
    description: "A boot image on the device records a kernel patch from an earlier run that doesn't check out, probably from an interrupted write (the browser console says more). Nothing was written. Flash AGNOS again (not bootloader only) to restore it.",
    icon: deviceExclamation,
  },
  [ErrorCode.TRUE_BLACK_UNAVAILABLE]: {
    status: 'True black not available',
    description: 'There is no true black bootloader for this AGNOS version, or the bootloader on the device is not one this flasher recognizes. Nothing was written. Unplug your device and start over with true black turned off, or with a different version.',
    icon: deviceExclamation,
  },
}

// Note: qcserial unbind hint is added dynamically in the component based on device type


function LinearProgress({ value, barColor }) {
  if (value === -1 || value > 100) value = 100
  return (
    <div className="relative w-full h-2 bg-gray-200 rounded-full overflow-hidden">
      <div
        className={`absolute top-0 bottom-0 left-0 w-full transition-all ${barColor}`}
        style={{ transform: `translateX(${value - 100}%)` }}
     />
    </div>
  )
}


function DeviceState({ serial, agnosVersion, fork, trueBlack }) {
  return (
    <div className="mt-8 p-3 px-4 border border-gray-200 bg-white rounded-md flex flex-row items-center gap-2">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 96 960 960"
        className="text-green-500"
        height="20"
        width="20"
      >
        <path
          fill="currentColor"
          d="M480 976q-32 0-52-20t-20-52q0-22 11-40t31-29V724H302q-24 0-42-18t-18-42V555q-20-9-31-26.609-11-17.608-11-40.108Q200 456 220 436t52-20q32 0 52 20t20 52.411Q344 511 333 528.5T302 555v109h148V324h-80l110-149 110 149h-80v340h148V560h-42V416h144v144h-42v104q0 24-18 42t-42 18H510v111q19.95 10.652 30.975 29.826Q552 884 552 904q0 32-20 52t-52 20Z"
       />
      </svg>
      <span className="font-mono">Device serial: {serial || 'unknown'}</span>
      {fork
        ? <span className="font-mono text-gray-500">· AGNOS {fork.version} ({fork.repo}@{fork.branch})</span>
        : agnosVersion && <span className="font-mono text-gray-500">· AGNOS {agnosVersion}</span>}
      {trueBlack && <span className="font-mono text-gray-500">· true black ({trueBlackLabel(trueBlack)})</span>}
    </div>
  )
}


function beforeUnloadListener(event) {
  // NOTE: not all browsers will show this message
  event.preventDefault()
  return (event.returnValue = "Flash in progress. Are you sure you want to leave?")
}


// Stepper/breadcrumb component
function Stepper({ steps, currentStep, onStepClick, locked = false }) {
  return (
    <div className="absolute top-0 left-0 right-0 p-4 flex items-center justify-center gap-2">
      {steps.map((stepName, index) => {
        const isCompleted = index < currentStep
        const isCurrent = index === currentStep
        const isClickable = isCompleted && !locked

        return (
          <div key={stepName} className="flex items-center">
            {index > 0 && (
              <div className={`w-8 h-0.5 mx-1 ${isCompleted ? 'bg-[#51ff00]' : 'bg-gray-300'}`} />
            )}
            <button
              onClick={() => isClickable && onStepClick(index)}
              disabled={!isClickable}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-medium transition-all ${
                isCurrent
                  ? 'bg-[#51ff00] text-black'
                  : isCompleted
                    ? `bg-[#51ff00]/80 text-black ${isClickable ? 'hover:bg-[#51ff00] cursor-pointer' : 'cursor-default'}`
                    : 'bg-gray-200 text-gray-500 cursor-default'
              }`}
            >
              {isCompleted && (
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              )}
              {stepName}
            </button>
          </div>
        )
      })}
    </div>
  )
}

// Landing page component
function LandingPage({ onStart }) {
  return (
    <div className="wizard-screen flex flex-col items-center justify-center h-full gap-8 p-8">
      <img src={comma} alt="comma" width={80} height={80} className="dark:invert" />
      <div className="text-center">
        <h1 className="text-4xl font-bold mb-4">flash.bxb.gg</h1>
        <p className="text-xl text-gray-600 max-w-md">
          Restore your comma device to a fresh factory state
        </p>
        <p className="mt-3 text-sm text-gray-500 max-w-md">
          Unofficial build that can also flash older AGNOS versions. The official flasher is at{' '}
          <a href="https://flash.comma.ai" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">flash.comma.ai</a>.
        </p>
      </div>
      <button
        onClick={onStart}
        className="px-12 py-4 text-2xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
      >
        Start
      </button>
    </div>
  )
}

// Windows Zadig driver setup component
const PRODUCT_ID = '9008'

function WindowsZadig({ deviceType, onNext }) {
  const isCommaFour = deviceType === DeviceType.COMMA_4
  const vendorId = isCommaFour ? '3801' : '05C6'
  return (
    <div className="wizard-screen flex flex-col items-center justify-center h-full gap-6 p-8 overflow-y-auto">
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2">Install USB Driver</h2>
        <p className="text-xl text-gray-600">Windows requires a driver to communicate with your device</p>
      </div>

      <div className="max-w-2xl space-y-6 text-lg">
        <div className="flex gap-4">
          <span className="flex-shrink-0 w-8 h-8 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-base">1</span>
          <div >
            <p>Download and run <a href="https://zadig.akeo.ie/" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline font-semibold">Zadig</a></p>
          </div>
        </div>

        <div className="flex gap-4">
          <span className="flex-shrink-0 w-8 h-8 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-base">2</span>
          <div >
            <p className="mb-2">Under <code className="bg-gray-200 px-1 rounded">Device</code> in the menu bar, select <code className="bg-gray-200 px-1 rounded">Create New Device</code></p>
            <img src={zadigCreateNewDevice} alt="Zadig Create New Device" className="rounded-lg border border-gray-300" width={460} />
          </div>
        </div>

        <div className="flex gap-4">
          <span className="flex-shrink-0 w-8 h-8 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-base">3</span>
          <div >
            <p className="mb-2">Fill in the form:</p>
            <ul className="list-none space-y-1 ml-2 mb-2">
              <li><span className="text-gray-500 mr-2">a.</span>Name: <code className="bg-gray-200 px-1 rounded">{isCommaFour ? 'comma four' : 'comma 3/3X'}</code></li>
              <li><span className="text-gray-500 mr-2">b.</span>USB ID: <code className="bg-gray-200 px-1 rounded">{vendorId}</code> and <code className="bg-gray-200 px-1 rounded">{PRODUCT_ID}</code></li>
            </ul>
            <img src={isCommaFour ? zadigFormFour : zadigFormThree} alt={`Zadig form with USB ID ${vendorId} ${PRODUCT_ID}`} className="rounded-lg border border-gray-300" width={460} />
          </div>
        </div>

        <div className="flex gap-4">
          <span className="flex-shrink-0 w-8 h-8 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-base">4</span>
          <div >
            <p>Click <code className="bg-gray-200 px-1 rounded">Install Driver</code></p>
          </div>
        </div>
      </div>

      <button
        onClick={onNext}
        className="px-8 py-3 text-xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
      >
        Done
      </button>
    </div>
  )
}

// Connect instructions component - shows how to physically connect the device
function ConnectInstructions({ deviceType, onNext }) {
  const isCommaFour = deviceType === DeviceType.COMMA_4

  return (
    <div className="wizard-screen flex flex-col items-center justify-center h-full gap-6 p-8">
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2">Connect your device</h2>
        <p className="text-xl text-gray-600">Follow these steps to prepare your device for flashing</p>
      </div>

      <div className="flex flex-col md:flex-row gap-8 items-center">
        <img
          src={isCommaFour ? qdlPortsFour : qdlPortsThree}
          alt={isCommaFour ? "comma four ports" : "comma three and 3X ports"}
          className="h-48"
       />

        <ol className="text-left space-y-3 text-lg">
          <li className="flex gap-3">
            <span className="flex-shrink-0 w-7 h-7 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-sm">A</span>
            <span>Unplug the device</span>
          </li>
          {!isCommaFour && (
            <li className="flex gap-3">
              <span className="flex-shrink-0 w-7 h-7 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-sm">B</span>
              <span>Wait for the light on the back to fully turn off</span>
            </li>
          )}
          <li className="flex gap-3">
            <span className="flex-shrink-0 w-7 h-7 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-sm">{isCommaFour ? 'B' : 'C'}</span>
            <span>Connect <strong>port 1</strong> to your computer</span>
          </li>
          <li className="flex gap-3">
            <span className="flex-shrink-0 w-7 h-7 rounded-full bg-[#51ff00] text-black flex items-center justify-center font-bold text-sm">{isCommaFour ? 'C' : 'D'}</span>
            <span>Connect <strong>port 2</strong> to your computer or a power brick</span>
          </li>
        </ol>
      </div>

      <p className="text-gray-500 text-xl">
        Your device&apos;s screen will remain blank. This is normal.
      </p>

      <button
        onClick={onNext}
        className="px-8 py-3 text-xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
      >
        Next
      </button>
    </div>
  )
}

// Linux unbind component
const DETACH_SCRIPT = 'for d in /sys/bus/usb/drivers/qcserial/*-*; do [ -e "$d" ] && echo -n "$(basename $d)" | sudo tee /sys/bus/usb/drivers/qcserial/unbind > /dev/null; done'

function LinuxUnbind({ onNext }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    navigator.clipboard.writeText(DETACH_SCRIPT)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="wizard-screen flex flex-col items-center justify-center h-full gap-6 p-8">
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2">Unbind from qcserial</h2>
        <p className="text-xl text-gray-600 max-w-lg">
          On Linux, devices in QDL mode are bound to the kernel&apos;s qcserial driver.
          Run this command in a terminal to unbind it:
        </p>
      </div>

      <div className="relative w-full max-w-2xl">
        <pre className="bg-[#111827] text-[#f3f4f6] p-4 rounded-lg text-sm overflow-x-auto font-mono">
          {DETACH_SCRIPT}
        </pre>
        <button
          onClick={handleCopy}
          className="absolute top-2 right-2 px-3 py-1 bg-blue-600 hover:bg-blue-500 active:bg-blue-400 text-white text-sm rounded transition-colors"
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>

      <button
        onClick={onNext}
        className="px-8 py-3 text-xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
      >
        Done
      </button>
    </div>
  )
}

// WebUSB connection screen - shows while waiting for user to select device
function WebUSBConnect({ onConnect }) {
  return (
    <div className="wizard-screen flex flex-col items-center justify-center h-full gap-6 p-8">
      <div className="p-8 rounded-full bg-yellow-500">
        <img src={cable} alt="connect" width={128} height={128} className="invert" />
      </div>
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2">Select your device</h2>
        <p className="text-xl text-gray-600 max-w-lg">
          Click the button below to open the device selector, then choose <code className="px-2 py-0.5 bg-[#51ff00] rounded font-mono text-black font-semibold">QUSB_BULK_CID</code> from the list.
        </p>
      </div>
      <button
        onClick={onConnect}
        className="px-8 py-3 text-xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
      >
        Connect
      </button>
    </div>
  )
}

// <option>s for AGNOS versions, with each run of versions in the same group wrapped in an <optgroup>
function AgnosVersionOptions({ versions }) {
  const runs = []
  for (const version of versions) {
    if (runs.length && runs.at(-1).group === version.group) runs.at(-1).versions.push(version)
    else runs.push({ group: version.group, versions: [version] })
  }
  return runs.map(({ group, versions }, i) => {
    const options = versions.map(({ version, label }) => <option key={version} value={version}>{label}</option>)
    return group ? <optgroup key={i} label={group}>{options}</optgroup> : <Fragment key={i}>{options}</Fragment>
  })
}

// True black bootloader options (config.trueBlackXbl variants; `custom` picks one of the oXX variants by voltage)
const TRUE_BLACK_VARIANTS = [
  {
    id: 'custom',
    title: 'Custom voltage',
    description: "comma's documented panel register (FE05:05, OVSSDEF) with another pulse count, so the panel asks for the supply voltage you pick, from -4.0 V (comma's voltage) to -3.5 V. Less negative is blacker, but dark grays and dim reds fade sooner. -3.5 V looked best on the one unit tested. Panel setting only.",
  },
  {
    id: 'comma',
    title: 'AGNOS 20.7 fix',
    description: "comma's own fix from AGNOS 20.7 (FE05:05 = 00): the panel sends no voltage pulses, which leaves the supply at its -4.0 V default. Keeps the most shadow detail, with some red glow left. Panel setting only.",
  },
  {
    id: 'bxb',
    title: 'bxb fix (hacky)',
    description: 'The original -3.5 V experiment: an undocumented panel bit (FE05:2A = 01) plus a direct write to an unpublished PMIC register that forces the supply to -3.5 V (it lasts until the device is fully powered off). Looks the same as the custom voltage at -3.5 V. Not available for AGNOS 20.7 and later.',
  },
]

/** The config.trueBlackXbl variant for a picker choice */
const trueBlackVariantFor = (choice, ovss) => (choice === 'custom' ? ovssVariant(ovss) : choice)

/** A variant as people read it */
function trueBlackLabel(variant) {
  const ovss = variantOvss(variant)
  if (ovss !== null) return `${ovssVolts(ovss).toFixed(1)} V`
  return { comma: 'AGNOS 20.7 fix', bxb: 'bxb fix' }[variant] ?? variant
}

// Custom voltage slider: the tested range (RECOMMENDED_OVSS) by default; behind a toggle, the panel's whole ELVSS
// range, with the tested range marked green and the rest yellow
const isRecommended = (pulses) => pulses >= RECOMMENDED_OVSS[0] && pulses <= RECOMMENDED_OVSS[1]
const STANDARD_OVSS = OVSS_PULSES.filter(isRecommended) // -4.0 V to -3.5 V
const FULL_TICKS = OVSS_PULSES.filter((pulses) => (pulses - 3) % 5 === 2) // -5.0, -4.5 ... -2.0 V

function voltageNote(pulses) {
  if (pulses === DEFAULT_OVSS) return 'Recommended: the blackest setting tested without losing dark detail.'
  if (isRecommended(pulses)) return pulses === RECOMMENDED_OVSS[0]
    ? "The same supply voltage as comma's fix: some red glow left, the most shadow detail."
    : 'Between -4.0 V (more shadow detail, a little glow) and -3.5 V (blacker).'
  if (pulses < RECOMMENDED_OVSS[0]) return `Outside the tested range: more negative than comma's -4.0 V, so more red glow in black areas (the factory setting is -5.0 V).`
  return `Outside the tested range: less negative than -3.5 V. Black barely changes, but dark grays, dim reds and greens fade or vanish (on the unit tested, -3.3 V kept about half of -3.5 V's dark-gray light, and -2.4 V lost most dark content).`
}

function VoltagePicker({ value, onChange, fullRange, onFullRange }) {
  const steps = fullRange ? OVSS_PULSES : STANDARD_OVSS
  const ticks = fullRange ? FULL_TICKS : STANDARD_OVSS
  const pct = (pulses) => ((steps.indexOf(pulses) / (steps.length - 1)) * 100).toFixed(2)
  const ok = isRecommended(value)
  const [lo, hi] = RECOMMENDED_OVSS.map(pct)
  const align = (pulses) => (pulses === steps[0] ? '' : pulses === steps.at(-1) ? '-translate-x-full' : '-translate-x-1/2')
  return (
    <div className="flex flex-col gap-1 pl-7 text-sm text-gray-600">
      <input
        type="range"
        min={0}
        max={steps.length - 1}
        step={1}
        value={Math.max(0, steps.indexOf(value))}
        onChange={(e) => onChange(steps[Number(e.target.value)])}
        aria-label="Panel supply voltage"
        aria-valuetext={`${ovssVolts(value).toFixed(1)} volts${ok ? '' : ', outside the tested range'}`}
        className={`w-full ${ok ? 'accent-[#51ff00]' : 'accent-yellow-500'}`}
      />
      <div aria-hidden="true" className="relative mx-2 h-1.5 rounded-full" style={{ background: fullRange ? `linear-gradient(to right, rgb(234 179 8) ${lo}%, #51ff00 ${lo}%, #51ff00 ${hi}%, rgb(234 179 8) ${hi}%)` : '#51ff00' }}>
        {steps.map((pulses) => (
          <span key={pulses} className={`absolute top-1.5 w-px ${ticks.includes(pulses) ? 'h-2 bg-gray-500' : 'h-1 bg-gray-400'}`} style={{ left: `${pct(pulses)}%` }} />
        ))}
      </div>
      <div aria-hidden="true" className="relative mx-2 h-4 font-mono text-xs">
        {ticks.map((pulses) => (
          <span key={pulses} className={`absolute ${align(pulses)}`} style={{ left: `${pct(pulses)}%` }}>{ovssVolts(pulses).toFixed(1)}</span>
        ))}
      </div>
      <span className={ok ? '' : 'text-yellow-700 dark:text-yellow-400'}>
        <span className="font-mono">{ovssVolts(value).toFixed(1)} V · FE05:05 = {value.toString(16).toUpperCase().padStart(2, '0')}</span>
        {' · '}{voltageNote(value)}
      </span>
      <label className="flex items-center gap-2 mt-1 cursor-pointer">
        <input
          type="checkbox"
          checked={fullRange}
          onChange={(e) => {
            onFullRange(e.target.checked)
            if (!e.target.checked && !isRecommended(value)) onChange(DEFAULT_OVSS)
          }}
          className="h-4 w-4 accent-yellow-500"
        />
        <span>Show the panel's full range, -5.2 V to -2.0 V (untested outside -4.0 V to -3.5 V)</span>
      </label>
    </div>
  )
}

// The picker's choices, kept for this tab so Retry (which reloads the page) starts from them. Only Retry restores
// them, once; a plain reload starts from the defaults.
const PICKER_KEY = 'devicePicker'
const PICKER_RESTORE_KEY = 'devicePicker:restore'
function loadPickerChoices() {
  try {
    if (sessionStorage.getItem(PICKER_RESTORE_KEY) !== '1') return {}
    sessionStorage.removeItem(PICKER_RESTORE_KEY)
    const saved = JSON.parse(sessionStorage.getItem(PICKER_KEY) ?? 'null')
    return saved && typeof saved === 'object' ? saved : {}
  } catch {
    return {}
  }
}
function restorePickerChoicesAfterReload() {
  try {
    sessionStorage.setItem(PICKER_RESTORE_KEY, '1')
  } catch {
    // Storage unavailable: Retry starts from the defaults
  }
}
function savePickerChoices(choices) {
  try {
    sessionStorage.setItem(PICKER_KEY, JSON.stringify(choices))
  } catch {
    // Storage unavailable: Retry starts from the defaults
  }
}

// Device picker component
function DevicePicker({ onSelect }) {
  const [saved] = useState(loadPickerChoices)
  const [selected, setSelected] = useState(Object.hasOwn(PICKER_DEVICES, saved.selected) ? saved.selected : null)
  const [agnosVersion, setAgnosVersion] = useState(typeof saved.agnosVersion === 'string' ? saved.agnosVersion : null) // null = latest
  const [showAll, setShowAll] = useState(saved.showAll === true) // also list nightly builds that no tracked fork uses
  const [trueBlack, setTrueBlack] = useState(saved.trueBlack === true) // comma four only: flash a true black bootloader
  const [trueBlackChoice, setTrueBlackChoice] = useState(TRUE_BLACK_VARIANTS.some((v) => v.id === saved.trueBlackChoice) ? saved.trueBlackChoice : 'custom') // which option (TRUE_BLACK_VARIANTS)
  const [trueBlackOvss, setTrueBlackOvss] = useState(OVSS_PULSES.includes(saved.trueBlackOvss) ? saved.trueBlackOvss : DEFAULT_OVSS) // custom voltage: FE05:05 pulse count
  const [trueBlackFullRange, setTrueBlackFullRange] = useState(saved.trueBlackFullRange === true) // custom voltage: offer the panel's whole range
  const ovss = trueBlackFullRange || STANDARD_OVSS.includes(trueBlackOvss) ? trueBlackOvss : DEFAULT_OVSS // outside the standard range only with the toggle on
  const trueBlackVariant = trueBlackVariantFor(trueBlackChoice, ovss)
  const [patchKernel, setPatchKernel] = useState(saved.patchKernel === true) // bootloader only: also patch the installed kernel's panel init
  const [bootloaderOnly, setBootloaderOnly] = useState(saved.bootloaderOnly === true) // comma four only: rewrite just the bootloader, keep data
  const [forkInput, setForkInput] = useState(typeof saved.forkInput === 'string' ? saved.forkInput : '') // optional fork branch whose AGNOS to flash instead
  const [forkCheck, setForkCheck] = useState({ status: 'idle' }) // idle | checking | ok (fork) | error (message), for `input`
  const isFour = selected === DeviceType.COMMA_4
  const agnosVersions = selected ? getAgnosVersions(selected, showAll) : []
  const isListed = (deviceType, all) => getAgnosVersions(deviceType, all).some((v) => v.version === agnosVersion)

  const selectDevice = (deviceType) => {
    setSelected(deviceType)
    // Go back to the latest release if the chosen version isn't available for this device
    if (!isListed(deviceType, showAll)) setAgnosVersion(null)
  }

  const forkText = forkInput.trim()
  const useFork = Boolean(forkText) && !(isFour && bootloaderOnly)
  const check = forkCheck.input === forkText ? forkCheck : { status: 'idle' }
  const fork = check.status === 'ok' ? check.fork : null
  const forkFits = fork && (PICKER_DEVICES[selected] ?? []).some((device) => isKnownBootChain(fork.images, device))
  const forkXbl = fork && config.trueBlackXbl[fork.images.find((image) => image.name === 'xbl')?.hash_raw]
  const forkHasTrueBlack = fork && Boolean(forkXbl) && Object.hasOwn(forkXbl.variants, trueBlackVariant)
  const forkReady = fork && forkFits && (!(isFour && trueBlack) || forkHasTrueBlack)
  const canContinue = Boolean(selected) && (!useFork || forkReady)

  const checkFork = async () => {
    const input = forkText
    if (!input) return
    setForkCheck({ status: 'checking', input })
    try {
      const resolved = await resolveFork(parseForkSource(input))
      setForkCheck((current) => (current.input === input ? { status: 'ok', input, fork: resolved } : current))
    } catch (err) {
      setForkCheck((current) => (current.input === input ? { status: 'error', input, message: err.message } : current))
    }
  }

  // A fork branch restored after Retry: look it up again rather than asking for another Check
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (forkText) checkFork() }, [])

  const forkStatus = (() => {
    if (!forkText) return { text: 'A GitHub or GitLab repository or branch: owner/repo (its default branch), owner/repo@branch, or author/branch (that author\'s openpilot). Flashes the AGNOS version that branch runs, instead of the one above.' }
    if (check.status === 'idle') return { text: 'Press Check to look up the AGNOS version this branch runs.' }
    if (check.status === 'checking') return { text: 'Checking…' }
    if (check.status === 'error') return { text: check.message, error: true }
    const what = `${fork.repo}@${fork.branch} runs AGNOS ${fork.version}`
    if (!forkFits) return { text: `${what}, but its bootloaders aren't ones comma shipped for this device.`, error: true }
    if (isFour && trueBlack && !forkXbl) return { text: `${what}, which has no true black bootloader. Turn true black off to flash it.`, error: true }
    if (isFour && trueBlack && !forkHasTrueBlack) return { text: `${what}, which has no bootloader with this true black option. Pick another option, or turn true black off.`, error: true }
    return { text: `${what}. Flashes that version (commit ${fork.commit.slice(0, 7)}).`, ok: true }
  })()

  const toggleShowAll = () => {
    if (showAll && !isListed(selected, false)) setAgnosVersion(null)
    setShowAll(!showAll)
  }

  return (
    <div className="wizard-screen flex flex-col items-center [justify-content:safe_center] h-full gap-8 p-8 pt-16 overflow-y-auto">
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2">Which device are you flashing?</h2>
        <p className="text-xl text-gray-600">Select your comma device</p>
      </div>

      <div className="flex flex-col sm:flex-row gap-6">
        <button
          onClick={() => selectDevice(DeviceType.COMMA_3)}
          className={`flex flex-col items-center gap-4 px-8 py-6 rounded-xl border-2 transition-colors ${
            selected === DeviceType.COMMA_3
              ? 'border-[#51ff00] bg-[#51ff00]/10'
              : 'border-gray-300 hover:border-gray-400'
          }`}
        >
          <img src={comma3XProduct} alt="comma three or comma 3X" className="h-32 object-contain" />
          <span className="text-xl font-semibold">comma three<br/>comma 3X</span>
        </button>

        <button
          onClick={() => selectDevice(DeviceType.COMMA_4)}
          className={`flex flex-col items-center gap-4 px-8 py-6 rounded-xl border-2 transition-colors ${
            selected === DeviceType.COMMA_4
              ? 'border-[#51ff00] bg-[#51ff00]/10'
              : 'border-gray-300 hover:border-gray-400'
          }`}
        >
          <img src={comma4Product} alt="comma four" className="h-32 object-contain" />
          <span className="text-xl font-semibold">comma four</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-3 w-full sm:w-auto">
        <label htmlFor="agnos-version" className="text-lg text-gray-600">AGNOS version</label>
        <select
          id="agnos-version"
          value={agnosVersion ?? ''}
          onChange={(e) => setAgnosVersion(e.target.value || null)}
          disabled={!selected || (isFour && bootloaderOnly) || useFork}
          className="w-full sm:w-[30rem] max-w-full px-3 py-2 text-base rounded-lg border-2 border-gray-300 bg-white enabled:hover:border-gray-400 focus:outline-none focus:border-[#51ff00] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <option value="">Latest (recommended)</option>
          <AgnosVersionOptions versions={agnosVersions} />
        </select>
        <button
          type="button"
          onClick={toggleShowAll}
          disabled={!selected || (isFour && bootloaderOnly) || useFork}
          title="Nightly AGNOS builds from openpilot master, between releases"
          className="text-sm text-blue-500 hover:underline whitespace-nowrap disabled:text-gray-400 disabled:no-underline disabled:cursor-not-allowed"
        >
          {showAll ? 'Fewer versions' : 'More versions'}
        </button>
      </div>

      <div className="flex flex-col items-center gap-1 w-full sm:w-auto">
        <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-3 w-full sm:w-auto">
          <label htmlFor="fork-branch" className="text-lg text-gray-600 whitespace-nowrap">Fork branch</label>
          <input
            id="fork-branch"
            list="fork-presets"
            value={forkInput}
            onChange={(e) => setForkInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && checkFork()}
            disabled={!selected || (isFour && bootloaderOnly)}
            placeholder="optional, e.g. gitlab.com/StarPilotHQ/starpilot@stable"
            spellCheck={false}
            autoCapitalize="off"
            className="w-full sm:w-[30rem] max-w-full px-3 py-2 text-base rounded-lg border-2 border-gray-300 bg-white enabled:hover:border-gray-400 focus:outline-none focus:border-[#51ff00] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          />
          <button
            type="button"
            onClick={checkFork}
            disabled={!useFork || check.status === 'checking'}
            className="text-sm text-blue-500 hover:underline whitespace-nowrap disabled:text-gray-400 disabled:no-underline disabled:cursor-not-allowed"
          >
            Check
          </button>
          <datalist id="fork-presets">
            {config.forkPresets.map((preset) => <option key={preset.source} value={preset.source}>{preset.name}</option>)}
          </datalist>
        </div>
        {selected && !(isFour && bootloaderOnly) && (
          <p role="status" className={`w-full sm:w-[38rem] max-w-full text-sm text-center ${forkStatus.error ? 'text-red-600 dark:text-red-400' : forkStatus.ok ? 'text-green-700 dark:text-green-400' : 'text-gray-500'}`}>
            {forkStatus.text}
          </p>
        )}
      </div>

      {selected === DeviceType.COMMA_4 && (
        <label className="flex items-start gap-3 w-full sm:w-[38rem] max-w-full text-left cursor-pointer">
          <input
            type="checkbox"
            checked={trueBlack}
            onChange={(e) => setTrueBlack(e.target.checked)}
            className="mt-1.5 h-4 w-4 accent-[#51ff00]"
          />
          <span>
            <span className="text-lg">True black display <span className="text-sm text-gray-500">(experimental)</span></span>
            <span className="block text-sm text-gray-600">
              Flashes a bootloader that turns off the red glow in black areas from the boot logo on. Lasts until an
              AGNOS update replaces the bootloader. If the device won't start afterwards, flash again with this off.
            </span>
          </span>
        </label>
      )}

      {isFour && trueBlack && (
        <fieldset className="flex flex-col gap-2 w-full sm:w-[38rem] max-w-full pl-7 text-left">
          <legend className="sr-only">True black version</legend>
          {TRUE_BLACK_VARIANTS.map(({ id, title, description }) => (
            <div key={id} className="flex flex-col gap-2">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="radio"
                  name="true-black-variant"
                  value={id}
                  checked={trueBlackChoice === id}
                  onChange={() => setTrueBlackChoice(id)}
                  className="mt-1.5 h-4 w-4 accent-[#51ff00]"
                />
                <span>
                  <span>{title}{id === 'custom' && <span className={`font-mono ${isRecommended(ovss) ? 'text-gray-500' : 'text-yellow-700 dark:text-yellow-400'}`}> · {ovssVolts(ovss).toFixed(1)} V</span>}</span>
                  <span className="block text-sm text-gray-600">{description}</span>
                </span>
              </label>
              {id === 'custom' && trueBlackChoice === 'custom' && <VoltagePicker value={ovss} onChange={setTrueBlackOvss} fullRange={trueBlackFullRange} onFullRange={setTrueBlackFullRange} />}
            </div>
          ))}
        </fieldset>
      )}

      {isFour && (
        <label className="flex items-start gap-3 w-full sm:w-[38rem] max-w-full text-left cursor-pointer">
          <input
            type="checkbox"
            checked={bootloaderOnly}
            onChange={(e) => setBootloaderOnly(e.target.checked)}
            className="mt-1.5 h-4 w-4 accent-[#51ff00]"
          />
          <span>
            <span className="text-lg">Only update the bootloader <span className="text-sm text-gray-500">(keeps your data)</span></span>
            <span className="block text-sm text-gray-600">
              {trueBlack
                ? 'Writes only the true black bootloader. Your installed software, settings and drives stay as they are.'
                : "Writes only the stock bootloader and removes a kernel patch this flasher added, undoing this flasher's true black (on AGNOS 20.7 and later, comma's own fix stays). Your installed software, settings and drives stay as they are."}
              {' '}Works with the installed AGNOS version if this flasher knows its bootloader (AGNOS 15.1 and later; on 20.7 and later comma's fix is already built in).
            </span>
          </span>
        </label>
      )}

      {isFour && bootloaderOnly && trueBlack && (
        <label className="flex items-start gap-3 w-full sm:w-[38rem] max-w-full text-left cursor-pointer">
          <input
            type="checkbox"
            checked={patchKernel}
            onChange={(e) => setPatchKernel(e.target.checked)}
            className="mt-1.5 h-4 w-4 accent-[#51ff00]"
          />
          <span>
            <span className="text-lg">Keep it after the screen turns off <span className="text-sm text-gray-500">(experimental)</span></span>
            <span className="block text-sm text-gray-600">
              Also adds the panel register write to the installed kernel, which otherwise resets it the first time the
              screen turns off and on (the bxb fix's voltage doesn't need this). A kernel that already has a fix built in is left as it is. Lasts until a software
              update replaces the kernel. Flashing the bootloader only again without this option removes it.
            </span>
          </span>
        </label>
      )}

      <button
        onClick={() => canContinue && (savePickerChoices({ selected, agnosVersion, showAll, trueBlack, trueBlackChoice, trueBlackOvss, trueBlackFullRange, patchKernel, bootloaderOnly, forkInput }), true) && onSelect(selected, isFour && bootloaderOnly ? null : agnosVersion, isFour && trueBlack ? trueBlackVariant : null, isFour && bootloaderOnly, useFork ? fork : null, isFour && bootloaderOnly && trueBlack && patchKernel)}
        disabled={!canContinue}
        className={`px-8 py-3 text-xl font-semibold rounded-full transition-colors ${
          canContinue
            ? 'bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black'
            : 'bg-gray-300 text-gray-500 cursor-not-allowed'
        }`}
      >
        Next
      </button>
    </div>
  )
}

// Build wizard steps dynamically based on platform and device
function getWizardSteps(selectedDevice) {
  const steps = ['Device']
  if (isWindows) steps.push('Driver')
  steps.push('Connect')
  if (isLinux && selectedDevice === DeviceType.COMMA_3) steps.push('Unbind')
  steps.push('Flash')
  return steps
}

// Map screen names to step names
const screenToStep = {
  device: 'Device',
  zadig: 'Driver',
  connect: 'Connect',
  unbind: 'Unbind',
  webusb: 'Flash',
  flash: 'Flash',
}

export default function Flash() {
  const [step, setStep] = useState(StepCode.INITIALIZING)
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState(-1)
  const [error, setError] = useState(ErrorCode.NONE)
  const [showDebugInfo, setShowDebugInfo] = useState(false)
  const [connected, setConnected] = useState(false)
  const [serial, setSerial] = useState(null)
  const [notices, setNotices] = useState([]) // what a finished flash left undone
  const [selectedDevice, setSelectedDevice] = useState(null)
  const [agnosVersion, setAgnosVersion] = useState(null) // null = latest
  const [fork, setFork] = useState(null) // resolved fork branch whose AGNOS to flash, instead of agnosVersion
  const [trueBlack, setTrueBlack] = useState(null) // true black variant, or null
  const [bootloaderOnly, setBootloaderOnly] = useState(false)
  const [patchKernel, setPatchKernel] = useState(false)
  const [wizardScreen, setWizardScreen] = useState('landing') // 'landing', 'device', 'zadig', 'connect', 'unbind', 'webusb', 'flash'

  const qdlManager = useRef(null)
  const imageManager = useImageManager()

  // Build steps based on current platform and selected device
  const wizardSteps = getWizardSteps(selectedDevice)
  const wizardStep = screenToStep[wizardScreen] ? wizardSteps.indexOf(screenToStep[wizardScreen]) : -1

  // Create one flash manager per mount: a second one would publish its own steps over an attempt in progress.
  // useImageManager's effect runs first, so its ref is already set here.
  useEffect(() => {
    let stale = false

    fetch(config.loader.url)
      .then((res) => res.arrayBuffer())
      .then((programmer) => {
        if (stale) return
        // Create QDL manager with callbacks that update React state
        qdlManager.current = new FlashManager(programmer, {
          onStepChange: setStep,
          onMessageChange: setMessage,
          onProgressChange: setProgress,
          onErrorChange: setError,
          onConnectionChange: setConnected,
          onSerialChange: setSerial,
          onNoticesChange: setNotices,
        })

        // Initialize the manager
        return qdlManager.current.initialize(imageManager.current)
      })
      .catch((err) => {
        if (stale) return
        console.error('Error initializing Flash manager:', err)
        setError(ErrorCode.UNKNOWN)
      })

    return () => { stale = true }
  }, [])

  // Transition to flash screen when connected
  useEffect(() => {
    if (connected && wizardScreen === 'webusb') {
      setWizardScreen('flash')
    }
  }, [connected, wizardScreen])

  // Handle user clicking start on landing page
  const handleStart = () => {
    setStep(StepCode.DEVICE_PICKER)
    setWizardScreen('device')
  }

  // Handle device selection
  const handleDeviceSelect = (deviceType, version, withTrueBlack, onlyBootloader, forkBranch, withKernelPatch) => {
    setSelectedDevice(deviceType)
    setAgnosVersion(version)
    setFork(forkBranch)
    setTrueBlack(withTrueBlack)
    setBootloaderOnly(onlyBootloader)
    setPatchKernel(Boolean(withKernelPatch))
    if (isWindows) {
      setWizardScreen('zadig')
    } else {
      setWizardScreen('connect')
    }
  }

  // Handle zadig done
  const handleZadigDone = () => {
    setWizardScreen('connect')
  }

  // Handle connect instructions next
  const handleConnectNext = () => {
    // On Linux with comma 3/3X, need to unbind qcserial BEFORE showing WebUSB picker
    if (isLinux && selectedDevice === DeviceType.COMMA_3) {
      setWizardScreen('unbind')
    } else {
      setWizardScreen('webusb')
    }
  }

  // Handle linux unbind done
  const handleUnbindDone = () => {
    setWizardScreen('webusb')
  }

  // Handle WebUSB connect button
  const handleWebUSBConnect = () => {
    qdlManager.current?.start(selectedDevice, agnosVersion, trueBlack, bootloaderOnly, fork, patchKernel)
  }

  // Handle going back in wizard
  const handleWizardBack = (toStep) => {
    const stepName = wizardSteps[toStep]
    if (stepName === 'Device') {
      setStep(StepCode.DEVICE_PICKER)
      setWizardScreen('device')
      setSelectedDevice(null)
      setAgnosVersion(null)
      setFork(null)
    } else if (stepName === 'Driver') {
      setWizardScreen('zadig')
    } else if (stepName === 'Connect') {
      setWizardScreen('connect')
    } else if (stepName === 'Unbind') {
      setWizardScreen('unbind')
    }
  }

  // Handle retry on error
  const handleRetry = () => {
    restorePickerChoicesAfterReload()
    window.location.reload()
  }

  // Render landing page
  if (wizardScreen === 'landing' && !error) {
    return (
      <>
        <ImagePreloader />
        <LandingPage onStart={handleStart} />
      </>
    )
  }

  // Render device picker
  if (wizardScreen === 'device' && !error) {
    return (
      <div className="relative h-full">
        <Stepper steps={wizardSteps} currentStep={wizardStep} onStepClick={handleWizardBack} />
        <DevicePicker onSelect={handleDeviceSelect} />
      </div>
    )
  }

  // Render Windows Zadig driver setup
  if (wizardScreen === 'zadig' && !error) {
    return (
      <div className="relative h-full">
        <Stepper steps={wizardSteps} currentStep={wizardStep} onStepClick={handleWizardBack} />
        <WindowsZadig deviceType={selectedDevice} onNext={handleZadigDone} />
      </div>
    )
  }

  // Render connect instructions
  if (wizardScreen === 'connect' && !error) {
    return (
      <div className="relative h-full">
        <Stepper steps={wizardSteps} currentStep={wizardStep} onStepClick={handleWizardBack} />
        <ConnectInstructions deviceType={selectedDevice} onNext={handleConnectNext} />
      </div>
    )
  }

  // Render linux unbind
  if (wizardScreen === 'unbind' && !error) {
    return (
      <div className="relative h-full">
        <Stepper steps={wizardSteps} currentStep={wizardStep} onStepClick={handleWizardBack} />
        <LinuxUnbind onNext={handleUnbindDone} />
      </div>
    )
  }

  // Render WebUSB connection screen
  if (wizardScreen === 'webusb' && !error) {
    // No going back while connecting: the attempt already uses the chosen device and version
    return (
      <div className="relative h-full">
        <Stepper steps={wizardSteps} currentStep={wizardStep} onStepClick={handleWizardBack} locked={step === StepCode.CONNECTING} />
        <WebUSBConnect onConnect={handleWebUSBConnect} />
      </div>
    )
  }

  const uiState = steps[step] || {}
  if (error) {
    Object.assign(uiState, errors[ErrorCode.UNKNOWN], errors[error])
  }
  let { status, description, bgColor = 'bg-gray-400', icon = bolt, iconStyle = 'invert', hideRetry = false, showDiscordHelp = false } = uiState

  // The four goes back into QDL mode on every boot while port 1 is connected to a computer, so the reboot at the
  // end lands in QDL mode again until that cable comes out
  if (step === StepCode.DONE && selectedDevice === DeviceType.COMMA_4) {
    description += ' Unplug port 1 (the cable to this computer) to start it; keep port 2 connected for power.'
  }

  // Add qcserial hint for Linux + comma 3/3X only
  if (error === ErrorCode.LOST_CONNECTION && isLinux && selectedDevice === DeviceType.COMMA_3) {
    description += ' Did you forget to unbind the device from qcserial?'
  }

  // Build Discord help link based on device type
  const discordChannel = selectedDevice === DeviceType.COMMA_4 ? 'hw-four' : 'hw-three-3x'
  const discordLink = showDiscordHelp && (
    <> If the problem persists, join <a href="https://discord.comma.ai" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline font-semibold">#{discordChannel}</a> on Discord for help.</>
  )


  let title
  if (message && !error) {
    title = message + '...'
    if (progress >= 0) {
      title += ` (${(progress * 100).toFixed(0)}%)`
    }
  } else if (error === ErrorCode.STORAGE_SPACE) {
    title = message
  } else {
    title = status
  }

  // warn the user if they try to leave the page while flashing (but not if there's an error)
  if (step >= StepCode.REPAIR_PARTITION_TABLES && step <= StepCode.FINALIZING && error === ErrorCode.NONE) {
    window.addEventListener("beforeunload", beforeUnloadListener, { capture: true })
  } else {
    window.removeEventListener("beforeunload", beforeUnloadListener, { capture: true })
  }

  // Don't allow going back once flashing has started, or from an error (Retry starts over)
  const canGoBack = step === StepCode.CONNECTING && !connected && error === ErrorCode.NONE

  return (
    <div id="flash" className="wizard-screen relative flex flex-col gap-8 justify-center items-center h-full pt-16 pb-12 overflow-y-auto overflow-x-hidden">
      {wizardStep >= 0 && (
        <Stepper
          steps={wizardSteps}
          currentStep={wizardStep}
          onStepClick={handleWizardBack}
          locked={!canGoBack}
       />
      )}
      <div className={`p-8 rounded-full ${bgColor}`}>
        <img
          src={icon}
          alt="status"
          width={128}
          height={128}
          className={`${iconStyle} ${!error && step !== StepCode.DONE ? 'animate-pulse' : ''}`}
       />
      </div>
      <div className="w-full max-w-3xl px-8 transition-opacity duration-300" style={{ opacity: progress === -1 ? 0 : 1 }}>
        <LinearProgress value={progress * 100} barColor={bgColor} />
      </div>
      <span className="text-3xl font-mono font-light">{title}</span>
      <span className="text-xl px-8 max-w-xl text-center">
        {description}{discordLink}
        {step === StepCode.DONE && notices.length > 0 && (
          <span className="block mt-4 text-base text-gray-600">
            {notices.map((notice) => <span key={notice} className="block">{notice}</span>)}
          </span>
        )}
        {error !== ErrorCode.NONE && hideRetry && !showDebugInfo && (
          <button
            onClick={() => setShowDebugInfo(true)}
            className="block mx-auto mt-2 text-sm text-gray-500 hover:text-gray-700 underline"
          >
            show debug info
          </button>
        )}
      </span>
      {error !== ErrorCode.NONE && !hideRetry && (
        <button
          className="px-8 py-3 text-xl font-semibold rounded-full bg-[#51ff00] hover:bg-[#45e000] active:bg-[#3acc00] text-black transition-colors"
          onClick={handleRetry}
        >
          Retry
        </button>
      )}
      {connected && <DeviceState serial={serial} agnosVersion={agnosVersion} fork={fork} trueBlack={trueBlack} />}
      {error !== ErrorCode.NONE && (!hideRetry || showDebugInfo) && (
        <DebugInfo
          error={error}
          step={step}
          selectedDevice={selectedDevice}
          agnosVersion={agnosVersion}
          fork={fork}
          trueBlack={trueBlack}
          bootloaderOnly={bootloaderOnly}
          patchKernel={patchKernel}
          serial={serial}
          message={message}
          onClose={hideRetry ? () => setShowDebugInfo(false) : undefined}
        />
      )}
    </div>
  )
}
