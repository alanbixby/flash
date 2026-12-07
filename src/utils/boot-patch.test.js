import { describe, expect, test } from 'vitest'

import { bootImageLength, bootPatchMark, patchBootImage } from './boot-patch'

import { PAGE, STOCK, bootImage, cmd, fdt, onCommands, sign, signatureValid, signedLength, stockImage } from './test-boot-image'

describe('patchBootImage', () => {
  test.each([
    ['comma', [0x05, 0x00]],
    ['bxb', [0x2a, 0x01]],
  ])('adds the %s write after FE 05 in every bantian on-command, and undoes it exactly', async (variant, write) => {
    const stock = await stockImage()
    const { image, changed, state } = await patchBootImage(stock, variant)
    expect(state).toBe(`added ${variant}`)
    expect(changed).toBe(2)
    expect(image.length).toBe(stock.length)
    expect(onCommands(image)).toEqual([cmd(...write), cmd(...write)])
    expect(await signatureValid(image)).toBe(true)
    expect(image.subarray(signedLength(image) + 256).some(Boolean)).toBe(false)
    expect(bootPatchMark(image)).toBe(variant)
    expect(bootPatchMark(stock)).toBeNull()

    expect((await patchBootImage(image, variant)).state).toBe(`already has ${variant}`)
    const undone = await patchBootImage(image, null)
    expect(undone.state).toBe(`removed ${variant}`)
    expect(undone.image).toEqual(stock)
  })

  test('adds a custom voltage like comma\'s fix, and switches between voltages', async () => {
    const stock = await stockImage()
    const o14 = await patchBootImage(stock, 'o14')
    expect(o14.state).toBe('added o14')
    expect(onCommands(o14.image)).toEqual([cmd(0x05, 0x14), cmd(0x05, 0x14)])
    expect(bootPatchMark(o14.image)).toBe('o14')
    const o12 = await patchBootImage(o14.image, 'o12')
    expect(o12.state).toBe('removed o14, added o12')
    expect(o12.image).toEqual((await patchBootImage(stock, 'o12')).image)
    expect((await patchBootImage(o12.image, null)).image).toEqual(stock)
  })

  test("changes the value of comma's own write on AGNOS 20.7 kernels, and puts it back exactly", async () => {
    const native = [...cmd(0xfe, 0x05), ...cmd(0x05, 0x00), ...STOCK.slice(9)]
    const image = await bootImage([fdt('comma tizi'), fdt('comma mici', native), fdt('ultimate provisioning', native)])
    const o14 = await patchBootImage(image, 'o14')
    expect(o14).toMatchObject({ changed: 2, state: 'added o14 in place of comma' })
    expect(o14.image.length).toBe(image.length)
    expect(onCommands(o14.image)).toEqual([cmd(0x05, 0x14), cmd(0x05, 0x14)])
    expect(await signatureValid(o14.image)).toBe(true)
    expect(bootPatchMark(o14.image)).toBe('o14')
    expect(new TextDecoder().decode(o14.image.subarray(596, 605))).toBe('tb:o14<00')
    expect((await patchBootImage(o14.image, 'o14')).state).toBe('already has o14')
    const o16 = await patchBootImage(o14.image, 'o16')
    expect(o16.state).toBe('removed o14, added o16 in place of comma')
    expect(onCommands(o16.image)).toEqual([cmd(0x05, 0x16), cmd(0x05, 0x16)])
    const undone = await patchBootImage(o16.image, null)
    expect(undone.state).toBe('removed o16')
    expect(undone.image).toEqual(image)
    // comma's fix or bxb's on such a kernel: back to the kernel's own comma write
    expect((await patchBootImage(o14.image, 'comma')).image).toEqual(image)
    const bxb = await patchBootImage(o14.image, 'bxb')
    expect(bxb.state).toBe('removed o14, kernel already has comma')
    expect(bxb.image).toEqual(image)
  })

  test('leaves a kernel that already has the chosen custom voltage, and refuses an unknown value', async () => {
    const own = await bootImage([fdt('comma mici', [...cmd(0xfe, 0x05), ...cmd(0x05, 0x14), ...STOCK.slice(9)])])
    expect(await patchBootImage(own, 'o14')).toMatchObject({ changed: 0, state: 'kernel already has o14' })
    expect(await patchBootImage(own, 'o12')).toMatchObject({ changed: 0, state: 'kernel already has o14' })
    const odd = await bootImage([fdt('comma mici', [...cmd(0xfe, 0x05), ...cmd(0x05, 0x01), ...STOCK.slice(9)])]) // 1 pulse, -5.4 V: outside the panel's range
    await expect(patchBootImage(odd, 'o14')).rejects.toThrow(/already sets FE05:05 differently/)
    // comma's write further down the page: not where an in-place change could be undone exactly
    const later = await bootImage([fdt('comma mici', [...cmd(0xfe, 0x05), ...cmd(0x91, 0x00), ...cmd(0x05, 0x00), ...STOCK.slice(18)])])
    await expect(patchBootImage(later, 'o14')).rejects.toThrow(/not right after FE 05/)
    expect(await patchBootImage(later, 'comma')).toMatchObject({ changed: 0, state: 'kernel already has comma' })
  })

  test('refuses a forged in-place mark', async () => {
    const forged = await stockImage()
    forged.set(new TextEncoder().encode('tb:comma<00'), 596)
    await sign(forged)
    expect(() => bootPatchMark(forged)).toThrow(/unknown patch/)
    const bxb = await stockImage()
    bxb.set(new TextEncoder().encode('tb:bxb<00'), 596)
    await sign(bxb)
    expect(() => bootPatchMark(bxb)).toThrow(/unknown patch/)
  })

  test('switches between variants', async () => {
    const comma = (await patchBootImage(await stockImage(), 'comma')).image
    const bxb = await patchBootImage(comma, 'bxb')
    expect(bxb.state).toBe('removed comma, added bxb')
    expect(bxb.image).toEqual((await patchBootImage(await stockImage(), 'bxb')).image)
  })

  test('leaves a kernel that already has either fix as it is', async () => {
    const native = [...cmd(0xfe, 0x05), ...cmd(0x05, 0x00), ...STOCK.slice(9)]
    const image = await bootImage([fdt('comma mici', native), fdt('ultimate provisioning', native)])
    const same = await patchBootImage(image, 'comma')
    expect(same).toMatchObject({ changed: 0, state: 'kernel already has comma' })
    expect(same.image).toBe(image)
    const other = await patchBootImage(image, 'bxb')
    expect(other).toMatchObject({ changed: 0, state: 'kernel already has comma' })
    expect(other.image).toBe(image)
    const odd = await bootImage([fdt('comma mici', [...cmd(0xfe, 0x05), ...cmd(0x2a, 0x02), ...STOCK.slice(9)])])
    await expect(patchBootImage(odd, 'comma')).rejects.toThrow(/already sets FE05:2a differently/)
    const both = await bootImage([fdt('comma mici', [...cmd(0xfe, 0x05), ...cmd(0x05, 0x00), ...cmd(0x2a, 0x01), ...STOCK.slice(9)])])
    await expect(patchBootImage(both, 'comma')).rejects.toThrow(/both fixes/)
    expect((await patchBootImage(image, null)).state).toBe('not patched')
  })

  test('refuses what it does not understand, without changing anything', async () => {
    await expect(patchBootImage(new Uint8Array(PAGE * 2), 'comma')).rejects.toThrow(/not an Android boot image/)
    const noPanel = await bootImage([fdt('comma tizi'), fdt('comma tici')])
    await expect(patchBootImage(noPanel, 'comma')).rejects.toThrow(/no bantian panel/)
    const twoPages = await bootImage([fdt('comma mici', [...STOCK, ...cmd(0xfe, 0x05)])])
    await expect(patchBootImage(twoPages, 'comma')).rejects.toThrow(/one FE 05 page select/)
    // A second visit to page 05 with a different header still counts
    const otherWait = [...STOCK, 0x39, 0x01, 0x00, 0x00, 0x05, 0x00, 0x02, 0xfe, 0x05, ...cmd(0x05, 0x11)]
    await expect(patchBootImage(await bootImage([fdt('comma mici', otherWait)]), 'comma')).rejects.toThrow(/one FE 05 page select in the panel on-command, found 2/)
    const truncated = await bootImage([fdt('comma mici', STOCK.slice(0, -1))])
    await expect(patchBootImage(truncated, 'comma')).rejects.toThrow(/truncated/)
    const badId = await stockImage()
    badId[PAGE] ^= 1
    await expect(patchBootImage(await sign(badId), 'comma')).rejects.toThrow(/header id/)
    await expect(patchBootImage(await stockImage(), 'other')).rejects.toThrow(/unknown variant/)
  })

  test("refuses an image that isn't signed with comma's key", async () => {
    await expect(patchBootImage(await stockImage().then((i) => bootImage([fdt('comma mici', STOCK)], { signed: false })), 'comma')).rejects.toThrow(/not signed/)
    const tampered = await stockImage()
    tampered[100] ^= 1 // in the command line, covered by the signature but not by the id
    await expect(patchBootImage(tampered, 'comma')).rejects.toThrow(/not signed/)
  })

  test('refuses data it could not restore exactly', async () => {
    const dtbs = [fdt('comma mici', STOCK)]
    const kernelEnd = PAGE + 5000 + dtbs.flat().length
    const padded = await bootImage(dtbs, { tweak: (image) => { image[kernelEnd + 3] = 0x7d } })
    await expect(patchBootImage(padded, 'comma')).rejects.toThrow(/nonzero kernel padding/)
    const afterSignature = await stockImage()
    afterSignature[afterSignature.length - 1] = 1
    await expect(patchBootImage(afterSignature, 'comma')).rejects.toThrow(/after the signature/)
    await expect(patchBootImage((await stockImage()).subarray(0, -PAGE), 'comma')).rejects.toThrow(/signature block/)
  })

  test('requires the comma mici tree itself to be part of the patched chain', async () => {
    const v16 = fdt('comma mici', STOCK)
    v16[23] = 16 // version 16: not parsed, so the chain would start at the provisioning tree
    const image = await bootImage([v16, fdt('ultimate provisioning', STOCK)])
    await expect(patchBootImage(image, 'comma')).rejects.toThrow(/one comma mici device tree/)
  })

  test('only counts register writes, not other packets with the same bytes', async () => {
    const maxReturnSize = [0x37, 0x01, 0x00, 0x00, 0x0a, 0x00, 0x02, 0x05, 0x00] // set maximum return packet size
    const image = await bootImage([fdt('comma mici', [...STOCK.slice(0, 9), ...maxReturnSize, ...STOCK.slice(9)])])
    expect((await patchBootImage(image, 'comma')).state).toBe('added comma')
  })

  test("refuses a header that records a patch the kernel doesn't have", async () => {
    const forged = await stockImage()
    forged.set(new TextEncoder().encode('tb:comma'), 596)
    await sign(forged)
    await expect(patchBootImage(forged, 'comma')).rejects.toThrow(/earlier patch added is missing|records a patch the kernel does not have/)
    await expect(patchBootImage(forged, null)).rejects.toThrow(/missing/)
    const foreign = await stockImage()
    foreign.set([1, 2, 3], 596)
    await sign(foreign)
    expect(bootPatchMark(foreign)).toBeNull()
    await expect(patchBootImage(foreign, 'comma')).rejects.toThrow(/unexpected data in the header id/)
  })

  test('refuses a device tree chain with a gap', async () => {
    const gap = await bootImage([fdt('comma mici', STOCK), [0, 0, 0, 0], fdt('ultimate provisioning', STOCK)])
    await expect(patchBootImage(gap, 'comma')).rejects.toThrow(/does not lead to the end/)
  })

  test('refuses when the kernel would need another page', async () => {
    // Kernel ends 4 bytes before a page boundary: the 9-byte insertion (12 padded) per tree does not fit
    const dtbs = [fdt('comma mici', STOCK)]
    const prefix = PAGE * 2 - dtbs.flat().length - 4
    await expect(patchBootImage(await bootImage(dtbs, { kernelPrefix: prefix }), 'comma')).rejects.toThrow(/not enough room/)
  })

  test('ignores a stray device tree magic inside the kernel', async () => {
    const image = await bootImage([fdt('comma mici', STOCK)], { kernelPrefix: 0 })
    const withStray = await bootImage([[0xd0, 0x0d, 0xfe, 0xed, 0, 0, 0, 8], fdt('comma mici', STOCK)], { kernelPrefix: 64 })
    expect((await patchBootImage(image, 'comma')).changed).toBe(1)
    expect((await patchBootImage(withStray, 'comma')).changed).toBe(1)
  })
})

test('bootImageLength covers the header, kernel pages and signature block', async () => {
  const image = await stockImage()
  expect(bootImageLength(image.subarray(0, PAGE))).toBe(image.length)
  expect(() => bootImageLength(new Uint8Array(PAGE))).toThrow(/not an Android boot image/)
  const page2k = image.slice(0, PAGE)
  new DataView(page2k.buffer).setUint32(36, 2048, true)
  expect(() => bootImageLength(page2k)).toThrow(/page size/)
})
