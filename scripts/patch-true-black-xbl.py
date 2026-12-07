#!/usr/bin/env python3
"""Build a comma four xbl with the full true black fix applied from the boot logo on.

Usage: python3 -I scripts/patch-true-black-xbl.py [--panel-only | --comma | --ovss HEX] STOCK_XBL OUT_XBL
  STOCK_XBL: e8acf2a9... or dd45c0fe... (AGNOS 15.1 to 20.6), or for --ovss also f289f018... (AGNOS 20.7 and later)

--comma: comma's own fix (AGNOS 20.7, agnos-kernel-sdm845 #160) instead of the two changes below: `39 05 00` + a 10 ms
delay right after `39 FE 05`, so FE05:05 (OVSSDEF, Raydium RM67162 user guide p. 198) = 00 and the panel sends no SWIRE
pulses, which leaves the IBB at its -4.0 V default. Panel only; no voltage override.

--ovss HEX: the same register with another pulse count, FE05:05 = HEX (03 to 23): the IBB moves to
-5.4 V + 0.1 V per pulse after the first, so 03 = -5.2 V ... 0F = -4.0 V ... 14 = -3.5 V ... 23 = -2.0 V, the panel's
ELVSS range (DWO DO0200FAT06 spec 6.1). Panel only.

--ovss HEX --template META.json: the same image, compressed so that the value can be changed without recompressing
(see TEMPLATE_DIGITS), and META.json listing where to write and what to expect for every value in OVSS_RANGE. On the 15.1-20.6
images the write is inserted as --comma does; AGNOS 20.7's image already has comma's `39 05 00`, whose value is changed
in place (same length).

Without either flag, two changes, both in DisplayDxe and both only on the comma four's (DWO panel, AMOLED) path:

1. Panel bit. In the DWO panel XML, `39 2A 01` + a 10 ms delay is inserted right after `39 FE 05`,
   matching the on-command added by agnos-kernel-sdm845 PR #1. To keep the XML the same length (its
   length is stored in DisplayDxe's panel table), as many bytes of inter-element whitespace are removed
   from the Active Timing group.
2. Voltage (skipped with --panel-only). In the AMOLED branch of the IBB/LAB power-up, right after IBB
   MODULE_RDY and before DisplayDxe's own SWIRE call, a `bl` to a trampoline in .text's zero padding
   replaces one instruction. (PSI may already have armed SWIRE; the status checks, not the timing, decide
   whether to write.) The trampoline writes nothing unless all of these hold:
   - the platform type DisplayDxe read at start-up (state block +0x48; x21 = that block here) is MICI 0x22;
   - the IBB and LAB status samples the stock code took earlier in the same call show neither rail
     regulating nor shorted (DC08/DE08 bits 7 and 6);
   - fresh IBB and LAB status reads succeed and show the same, the rule used by agnos-kernel-sdm845 PR #2.
   It then calls the IBB protocol's ConfigOutputVolt(PMIC 1, override, 3500 mV), a masked write (mask 0xBF,
   bit 6 kept) that sets DC41 = (old & 0x40) | 0x95 (-3.5 V), and reads it back. A retry (3 attempts in
   all, each re-running the fresh checks) follows only a write that reported success and a clean readback
   (no error, IBB neither regulating nor shorted) whose voltage doesn't match; anything else ends it.
   DC41 ends up unchanged or overridden to -3.5 V; there is no fallback write. The readback is best effort
   (PmicDxe's GetStatus drops a DC41 read error), so a stale match can end the retries early and leave the
   previous voltage, which is safe. It then replays the replaced instruction and returns.

Everything else is rebuilt around it: FFS checksums, the gzip-compressed DXE volume, the outer FFS/section
sizes and the MBN hash table.
"""
import hashlib
import struct
import sys
import zlib

# Every comma four (mici) AGNOS build from 15.1 to 20.6 ships one of these two stock xbl images.
STOCK_SHA256 = {
  'e8acf2a9cc7f0ce84cb803bfea9477f765c0d7b4daf26048e59651b9e6a7bfbb',  # AGNOS 18.1.1 to 20.6.1
  'dd45c0febdf0e022dab82ed0219370a86e8e6c0dfabfe29f3dab7eb1174d6bc6',  # AGNOS 15.1 to 18.1
}
# AGNOS 20.7 and later: comma's fix is already in its panel XML (COMMA_SEQ, XML 0x956 bytes). Only --ovss applies.
NATIVE_COMMA_SHA256 = {'f289f018c2fd1437f8e530cd6b986850a14078ce110c6c7b2fc18e8e06103729'}
OVSS_RANGE = range(0x03, 0x24)  # FE05:05 pulse counts --ovss accepts: -5.2 V to -2.0 V, the panel's ELVSS range
# --template: the two hex digits of the value sit alone in a stored (uncompressed) deflate block, so the flasher can
# derive any OVSS_RANGE value from one image: write the digits, the gzip CRC-32 (listed per value) and the segment's
# SHA-256 in the MBN hash table, then check the image against the SHA-256 listed for that value.
TEMPLATE_DIGITS = 2
SEG = 11                      # ELF segment holding the 2 MiB UEFI FD
FV_FILE = 0x2b4d8             # FFS file (FV_IMAGE) wrapping the gzip section, offset inside the FD
OLD_SEQ = b'<DSIInitSequence> 39 FE 05\n FF 0A\n'
# IBB power-up in the AMOLED branch, from the IBB+0x20 (soft-start) call through IBB+0x10 (MODULE_RDY) to the
# SWIRE/flag test, as in the e8acf2a9 build at DisplayDxe 0x133cc. PC-relative fields are masked when matching.
HOOK_SIG = bytes.fromhex(
  'f60b40f9e0030032e1031a32cb1240f960013fd6a00000b4a10000f021fc3391'
  'e00301322fb7ff97e80b40f9e0030032e10300320c0940f980013fd6a00000b4'
  'a10000f021a42e91e003013225b7ff97ab2e40b97f050071')
HOOK_AT = 0x50              # offset of `ldr w11, [x21, #0x2c]` in HOOK_SIG, replaced by the `bl`
IBB_VOLTAGE_MV = 3500       # ConfigOutputVolt: DC41 = (override << 7) | (mV - 1400) / 100 = 0x95
WRITE_ATTEMPTS = 3
PLATFORM_TYPE = 0x48        # DisplayDxe state block (x21 at the hook): platform type, filled at start-up
MICI = 0x22                 # TICI 0x20, TIZI 0x21, MICI 0x22, ULTIMATE_PROVISIONING 0x23, TIKI 0x24

# Protocol layouts (PmicDxe e8acf2a9/dd45c0fe, identical): IBB slots +0x30 ConfigOutputVolt(idx, override, mV),
# +0x38 GetStatus(idx, *st); LAB slot +0x30 GetStatus(idx, *st). GetStatus returns the DC08/DE08 read errors (the
# rail flags the guard uses), but drops some other reads' errors, DC41 (0x8b90) among them; on error the wrapper
# does not copy the flags out, so the trampoline treats any error as "unknown" and stops.
# IBB st: +0x0c DC41 override bit, +0x10 DC41 voltage in mV, +0x28 DC08 bit 7 (VREG_OK), +0x29 DC08 bit 6 (short).
# LAB st: +0x14 DE08 bit 7 (VREG_OK), +0x15 NOT DE08 bit 6 (1 = no short).
# Caller frame at the hook: [sp,#0x10] = IBB protocol, [sp,#0x8] = LAB protocol. Earlier in the same call the
# stock code samples IBB status into [sp,#0x38] and LAB status into [sp,#0x10] (both must succeed to reach the
# hook) and later overwrites only the first 8 bytes of each, so their rail flags are still there at the hook.
STOCK_SAMPLES = (                # (offset before the hook, expected word): the instructions that set them up
  (0x3cc, 0x9100e3e1),           # add x1, sp, #0x38   (IBB GetStatus buffer)
  (0x3c8, 0xf9401d4b),           # ldr x11, [x10, #0x38] (IBB GetStatus)
  (0x37c, 0x910043e1),           # add x1, sp, #0x10   (LAB GetStatus buffer)
  (0x378, 0xf940196c),           # ldr x12, [x11, #0x30] (LAB GetStatus)
)
STOCK_IBB, STOCK_LAB = 0x38, 0x10
FRAME = 0x70                # x29/x30 at +0, x19/x20 at +0x10, status buffer at +0x20 (0x40 bytes), x22 at +0x60
BUF = 0x20


def assemble():
  """The trampoline: write DC41 only while both rails are off and unshorted, read it back, stop on a short."""
  ops = []  # (label or None, encoder(pc, labels) -> word)
  def op(f): ops.append((None, f))
  def lab(name): ops.append((name, None))
  def w(x): op(lambda pc, L, x=x: x)
  def ldr_x(rt, rn, off): w(0xf9400000 | (off // 8) << 10 | rn << 5 | rt)
  def str_x(rt, rn, off): w(0xf9000000 | (off // 8) << 10 | rn << 5 | rt)
  def ldr_w(rt, rn, off): w(0xb9400000 | (off // 4) << 10 | rn << 5 | rt)
  def ldrb(rt, rn, off): w(0x39400000 | off << 10 | rn << 5 | rt)
  def movz(rd, imm):
    assert 0 <= imm < 1 << 16, imm
    w(0x52800000 | imm << 5 | rd)
  def add_x(rd, rn, imm): w(0x91000000 | imm << 10 | rn << 5 | rd)
  def blr(rn): w(0xd63f0000 | rn << 5)
  def br19(base, rt, target):
    op(lambda pc, L, base=base, rt=rt, t=target: base | (((L[t] - pc) // 4) & 0x7ffff) << 5 | rt)
  def cbz_w(rt, t): br19(0x34000000, rt, t)
  def cbnz_w(rt, t): br19(0x35000000, rt, t)
  def cbnz_x(rt, t): br19(0xb5000000, rt, t)
  def b_cond(cond, t): br19(0x54000000, cond, t)
  def imm12(imm):
    assert 0 <= imm < 4096, imm
    return imm << 10
  def cmp_w(rn, imm): w(0x71000000 | imm12(imm) | rn << 5 | 31)
  def subs_w(rd, rn, imm): w(0x71000000 | imm12(imm) | rn << 5 | rd)
  EQ, NE = 0, 1
  SP = 31

  w(0xa9800000 | ((-FRAME // 8) & 0x7f) << 15 | 30 << 10 | SP << 5 | 29)   # stp x29, x30, [sp, #-FRAME]!
  w(0xa9000000 | (0x10 // 8) << 15 | 20 << 10 | SP << 5 | 19)             # stp x19, x20, [sp, #0x10]
  str_x(22, SP, 0x60)
  ldr_x(19, SP, FRAME + 0x10)        # x19 = IBB protocol
  ldr_x(20, SP, FRAME + 0x08)        # x20 = LAB protocol
  ldr_w(8, 21, PLATFORM_TYPE)        # comma four only: the comma 3X shares this xbl and its AMOLED path
  cmp_w(8, MICI)
  b_cond(NE, 'done')
  ldrb(8, SP, FRAME + STOCK_IBB + 0x28)   # stock's own earlier samples in this call: regulating or short -> stop
  cbnz_w(8, 'done')
  ldrb(8, SP, FRAME + STOCK_IBB + 0x29)
  cbnz_w(8, 'done')
  ldrb(8, SP, FRAME + STOCK_LAB + 0x14)
  cbnz_w(8, 'done')
  ldrb(8, SP, FRAME + STOCK_LAB + 0x15)
  cbz_w(8, 'done')

  def get_status(proto, slot):
    ldr_x(8, proto, slot)
    movz(0, 1)
    add_x(1, SP, BUF)
    blr(8)

  movz(22, WRITE_ATTEMPTS)
  lab('attempt')
  get_status(19, 0x38)               # IBB status (DC08 read errors are returned)
  cbnz_x(0, 'done')
  ldrb(8, SP, BUF + 0x28)            # IBB regulating
  cbnz_w(8, 'done')
  ldrb(8, SP, BUF + 0x29)            # IBB short
  cbnz_w(8, 'done')
  get_status(20, 0x30)               # LAB status
  cbnz_x(0, 'done')
  ldrb(8, SP, BUF + 0x14)            # LAB regulating
  cbnz_w(8, 'done')
  ldrb(8, SP, BUF + 0x15)            # LAB no-short flag
  cbz_w(8, 'done')

  ldr_x(8, 19, 0x30)                 # ConfigOutputVolt(1, 1, 3500)
  movz(0, 1)
  movz(1, 1)
  movz(2, IBB_VOLTAGE_MV)
  blr(8)
  cbnz_x(0, 'done')                  # write reported an error: stop
  get_status(19, 0x38)               # read back (best effort)
  cbnz_x(0, 'done')                  # read error: flags unknown (a short may be hidden), stop
  ldrb(8, SP, BUF + 0x28)            # IBB now regulating: stop
  cbnz_w(8, 'done')
  ldrb(8, SP, BUF + 0x29)            # IBB short seen: stop, never write again (as the kernel guard)
  cbnz_w(8, 'done')
  ldrb(8, SP, BUF + 0x0c)
  cmp_w(8, 1)
  b_cond(NE, 'retry')
  ldr_w(8, SP, BUF + 0x10)
  cmp_w(8, IBB_VOLTAGE_MV)
  b_cond(EQ, 'done')
  lab('retry')
  subs_w(22, 22, 1)
  b_cond(NE, 'attempt')

  lab('done')
  ldr_x(22, SP, 0x60)
  w(0xa9400000 | (0x10 // 8) << 15 | 20 << 10 | SP << 5 | 19)             # ldp x19, x20, [sp, #0x10]
  w(0xa8c00000 | ((FRAME // 8) & 0x7f) << 15 | 30 << 10 | SP << 5 | 29)    # ldp x29, x30, [sp], #FRAME
  op(None)                           # the replaced instruction
  w(0xd65f03c0)                      # ret

  labels, pc = {}, 0
  for name, f in ops:
    if name:
      labels[name] = pc
    else:
      pc += 4
  words, pc = [], 0
  for name, f in ops:
    if name:
      continue
    words.append(None if f is None else f(pc, labels))
    pc += 4
  return words


TRAMPOLINE = assemble()
NEW_SEQ = b'<DSIInitSequence> 39 FE 05\n FF 0A\n 39 2A 01\n FF 0A\n'
# --comma: comma's own fix instead, as in AGNOS 20.7's xbl and agnos-kernel-sdm845 #160: FE05:05 (OVSSDEF) = 00, which
# makes the panel request a less negative ELVSS over SWIRE. Panel only; no voltage override.
COMMA_SEQ = b'<DSIInitSequence> 39 FE 05\n FF 0A\n 39 05 00\n FF 0A\n'


def ovss_seq(pulses):
  return b'<DSIInitSequence> 39 FE 05\n FF 0A\n 39 05 %02X\n FF 0A\n' % pulses


def fail(msg):
  sys.exit('error: ' + msg)


def ffs_header_checksum(hdr):
  h = bytearray(hdr)
  h[16] = 0
  h[17] = 0
  h[23] = 0  # State is excluded
  return (-sum(h)) & 0xff


def walk_ffs(fv):
  hdrlen = struct.unpack_from('<H', fv, 0x30)[0]
  off = hdrlen
  fvlen = struct.unpack_from('<Q', fv, 0x20)[0]
  while off + 24 <= fvlen:
    size = int.from_bytes(fv[off + 20:off + 23], 'little')
    if fv[off:off + 24] == b'\xff' * 24 or size == 0xffffff or size < 24:
      break
    yield off, size
    off = (off + size + 7) & ~7


def ui_name(fv, off, size):
  s = off + 24
  while s + 4 <= off + size:
    ssize = int.from_bytes(fv[s:s + 3], 'little')
    if ssize < 4:
      break
    if fv[s + 3] == 0x15:
      return fv[s + 4:s + ssize].decode('utf-16-le').rstrip('\0')
    s = (s + ssize + 3) & ~3
  return None


def sig_mask(word):
  if word & 0x9f000000 == 0x90000000:
    return 0x9f00001f  # adrp: page offset differs between builds
  if word & 0xfc000000 == 0x94000000:
    return 0xfc000000  # bl: target offset differs
  if word & 0xffc00000 == 0x91000000:
    return 0xffc003ff  # add x, x, #imm: string offset differs
  return 0xffffffff


def patch_voltage(body):
  """Patch the PE32 image of DisplayDxe inside its FFS file body (bytes from the FFS header)."""
  s = 24
  while True:
    if s + 4 > len(body):
      fail('no PE32 section in DisplayDxe')
    ssize = int.from_bytes(body[s:s + 3], 'little')
    if ssize < 4 or s + ssize > len(body):
      fail('bad section in DisplayDxe')
    if body[s + 3] == 0x10:
      break
    s = (s + ssize + 3) & ~3
  pe0, pe_end = s + 4, s + ssize
  pe = bytearray(body[pe0:pe_end])
  e_lfanew = struct.unpack_from('<I', pe, 0x3c)[0]
  if pe[:2] != b'MZ' or pe[e_lfanew:e_lfanew + 4] != b'PE\0\0':
    fail('DisplayDxe is not a PE image')
  nsec = struct.unpack_from('<H', pe, e_lfanew + 6)[0]
  opt = struct.unpack_from('<H', pe, e_lfanew + 20)[0]
  if struct.unpack_from('<H', pe, e_lfanew + 24)[0] != 0x20b or struct.unpack_from('<I', pe, e_lfanew + 24 + 108)[0] <= 5:
    fail('DisplayDxe is not PE32+ with a relocation directory')
  secs = {}
  for i in range(nsec):
    sh = e_lfanew + 24 + opt + 40 * i
    name = bytes(pe[sh:sh + 8]).rstrip(b'\0')
    vsize, va, rsize, raw = struct.unpack_from('<IIII', pe, sh + 8)
    secs[name] = (va, vsize, raw, rsize)
  if b'.text' not in secs:
    fail('no .text section')
  va, vsize, raw, rsize = secs[b'.text']
  if va != raw or vsize != rsize or raw + rsize > len(pe):
    fail('unexpected .text layout')

  sig = [struct.unpack_from('<I', HOOK_SIG, 4 * i)[0] for i in range(len(HOOK_SIG) // 4)]
  hits = [o for o in range(raw, raw + rsize - len(HOOK_SIG), 4)
          if all(struct.unpack_from('<I', pe, o + 4 * i)[0] & sig_mask(w) == w & sig_mask(w) for i, w in enumerate(sig))]
  if len(hits) != 1:
    fail('IBB power-up sequence found %d times' % len(hits))
  hook = hits[0] + HOOK_AT
  replaced = struct.unpack_from('<I', pe, hook)[0]
  if replaced != 0xb9402eab:  # ldr w11, [x21, #0x2c]
    fail('unexpected instruction at the hook')
  for back, word in STOCK_SAMPLES:
    if struct.unpack_from('<I', pe, hook - back)[0] != word:
      fail('stock status samples not where expected')

  # Trampoline in the zero padding at the end of .text, 16-byte aligned, with a margin after the last code
  end = raw + rsize
  tail = end
  while pe[tail - 1] == 0:
    tail -= 1
  cave = (tail + 0x40 + 15) & ~15
  code = b''.join(struct.pack('<I', replaced if w is None else w) for w in TRAMPOLINE)
  if cave + len(code) > end:
    fail('no room for the trampoline')

  # .reloc must not touch the hook or the trampoline (the code is position independent)
  rva, rsz = struct.unpack_from('<II', pe, e_lfanew + 24 + 112 + 5 * 8)
  rel = [v for v in secs.values() if v[0] <= rva < v[0] + v[1]]
  if len(rel) != 1 or rel[0][0] != rel[0][2] or rva + rsz > rel[0][0] + rel[0][3] or rva + rsz > len(pe):
    fail('unexpected relocation directory layout')
  p = rva
  while p < rva + rsz:
    page, bsize = struct.unpack_from('<II', pe, p)
    if bsize < 8 or bsize % 4 or p + bsize > rva + rsz:
      fail('malformed relocation block')
    for k in range(8, bsize, 2):
      ent = struct.unpack_from('<H', pe, p + k)[0]
      if ent >> 12:
        at = page + (ent & 0xfff)
        if hook - 8 < at < hook + 4 or cave - 8 < at < cave + len(code):
          fail('relocation inside the patch')
    p += bsize

  pe[cave:cave + len(code)] = code
  imm = (cave - hook) // 4
  if not 0 < imm < 1 << 25:
    fail('trampoline out of bl range')
  struct.pack_into('<I', pe, hook, 0x94000000 | (imm & 0x3ffffff))
  return body[:pe0] + bytes(pe) + body[pe_end:], hook, cave


def patch_displaydxe(fv, voltage, new_seq=NEW_SEQ, old_seq=OLD_SEQ, xml_len=0x945):
  for off, size in walk_ffs(fv):
    if ui_name(fv, off, size) != 'DisplayDxe':
      continue
    body = bytes(fv[off:off + size])
    if body.count(OLD_SEQ) != 1 or body.count(old_seq) != 1:
      fail('DWO init sequence not found exactly once')
    start = body.index(b'<?xml version="1.0" encoding="utf-8"?><PanelDescription>DWO DO0200FAT06')
    end = body.index(b'\0', start)  # NUL-terminated; DisplayDxe's panel table stores this length
    xml = body[start:end]
    if len(xml) != xml_len or not xml.rstrip().endswith(b'</Group>') or xml.count(old_seq) != 1:
      fail('unexpected DWO XML bounds')
    grow = len(new_seq) - len(old_seq)
    timing_end = xml.index(b'</Group>')
    head, rest = xml[:timing_end], xml[timing_end:]
    if grow < 0 or head.count(b'> <') < grow:
      fail('not enough whitespace to absorb the insertion')
    if grow:
      head = head.replace(b'> <', b'><', grow)
    new = head + rest.replace(old_seq, new_seq)
    if len(new) != len(xml):
      fail('length mismatch after patch')
    body = body[:start] + new + body[end:]
    hook = cave = None
    if voltage:
      body, hook, cave = patch_voltage(body)
    attr = body[19]
    hdr = bytearray(body[:24])
    hdr[16] = ffs_header_checksum(hdr)
    if attr & 0x40:  # FFS_ATTRIB_CHECKSUM
      hdr[17] = (-sum(body[24:])) & 0xff
    else:
      hdr[17] = 0xaa
    fv[off:off + size] = bytes(hdr) + body[24:]
    return xml, new, hook, cave
  fail('DisplayDxe not found')


def apply_template(img, meta, pulses):
  """What the flasher does (src/utils/true-black.js): the value's digits, its CRC-32, the segment hash"""
  out = bytearray(img)
  out[meta['digitsAt']:meta['digitsAt'] + TEMPLATE_DIGITS] = b'%02X' % pulses
  out[meta['crcAt']:meta['crcAt'] + 4] = struct.pack('<I', meta['values']['o%02x' % pulses]['crc'])
  off, size = meta['segment']
  out[meta['segmentHashAt']:meta['segmentHashAt'] + 32] = hashlib.sha256(bytes(out[off:off + size])).digest()
  return out


def write_template_meta(path, img, inner, v, digits_at, crc_at, segment, segment_hash_at, template_pulses):
  import json
  meta = {'digitsAt': digits_at, 'crcAt': crc_at, 'segment': list(segment), 'segmentHashAt': segment_hash_at, 'values': {}}
  if bytes(img[digits_at:digits_at + TEMPLATE_DIGITS]) != b'%02X' % template_pulses:
    fail('template digits not where expected')
  for pulses in OVSS_RANGE:
    expect = bytearray(inner)
    expect[v:v + TEMPLATE_DIGITS] = b'%02X' % pulses
    meta['values']['o%02x' % pulses] = {'crc': zlib.crc32(expect)}
    out = apply_template(img, meta, pulses)
    # Check the derived image: its volume unpacks to the template's with only the digits changed
    off, size = segment
    fd = bytes(out[off:off + size])
    d = zlib.decompressobj(31)
    gz_from = FV_FILE + 24 + struct.unpack_from('<H', fd, FV_FILE + 24 + 20)[0]
    if d.decompress(fd[gz_from:]) != bytes(expect) or not d.eof:
      fail('derived image for %02X does not unpack to the expected volume' % pulses)
    meta['values']['o%02x' % pulses]['hash'] = hashlib.sha256(out).hexdigest()
  if meta['values']['o%02x' % template_pulses]['hash'] != hashlib.sha256(img).hexdigest():
    fail('template does not derive to itself')
  open(path, 'w').write(json.dumps(meta, indent=1) + '\n')


def main():
  args = sys.argv[1:]
  ovss = None
  if '--ovss' in args:
    i = args.index('--ovss')
    try:
      ovss = int(args[i + 1], 16)
    except (IndexError, ValueError):
      fail('--ovss needs a hex pulse count')
    if ovss not in OVSS_RANGE:
      fail('--ovss must be %02X to %02X' % (OVSS_RANGE[0], OVSS_RANGE[-1]))
    del args[i:i + 2]
  meta_path = None
  if '--template' in args:
    i = args.index('--template')
    if ovss is None or i + 1 >= len(args):
      fail('--template needs --ovss and a META.json path')
    meta_path = args[i + 1]
    del args[i:i + 2]
  comma = '--comma' in args
  if sum(flag in args for flag in ('--panel-only', '--comma')) + (ovss is not None) > 1:
    fail('use at most one of --panel-only, --comma and --ovss')
  voltage = '--panel-only' not in args and not comma and ovss is None
  paths = [a for a in args if a not in ('--panel-only', '--comma')]
  if len(paths) != 2 or any(p.startswith('--') for p in paths):
    fail(__doc__.split('\n\n')[1])
  stock_path, out_path = paths
  img = bytearray(open(stock_path, 'rb').read())
  stock_hash = hashlib.sha256(img).hexdigest()
  native = stock_hash in NATIVE_COMMA_SHA256
  if stock_hash not in STOCK_SHA256 and not (native and ovss is not None):
    fail('input is not a known stock comma four xbl' + (' for this option (AGNOS 20.7 and later take only --ovss)' if native else ''))
  if ovss is None:
    seqs = dict(new_seq=COMMA_SEQ if comma else NEW_SEQ)
  elif native:
    seqs = dict(new_seq=ovss_seq(ovss), old_seq=COMMA_SEQ, xml_len=0x956)
  else:
    seqs = dict(new_seq=ovss_seq(ovss))

  phoff, = struct.unpack_from('<Q', img, 0x20)
  phentsize, phnum = struct.unpack_from('<HH', img, 0x36)
  phdrs = [struct.unpack_from('<IIQQQQQQ', img, phoff + i * phentsize) for i in range(phnum)]
  seg_off, seg_size = phdrs[SEG][2], phdrs[SEG][5]
  fd = bytearray(img[seg_off:seg_off + seg_size])

  # Outer FFS file -> GUID-defined gzip section -> inner FV
  o = FV_FILE
  fsize = int.from_bytes(fd[o + 20:o + 23], 'little')
  s = o + 24
  dataoff = struct.unpack_from('<H', fd, s + 20)[0]
  gz_start = s + dataoff
  d = zlib.decompressobj(31)
  inner = bytearray(d.decompress(bytes(fd[gz_start:o + fsize])))
  if not d.eof:
    fail('gzip stream did not end inside the FFS file')
  # inner = RAW section (4 bytes) + FV_IMAGE section header (4) + FV
  fv_off = 8
  fv_len = struct.unpack_from('<Q', inner, fv_off + 0x20)[0]
  fv = inner[fv_off:fv_off + fv_len]
  old_xml, new_xml, hook, cave = patch_displaydxe(fv, voltage, **seqs)
  inner[fv_off:fv_off + fv_len] = fv

  # Recompress with the same gzip header shape (mtime 0, no flags, OS 3)
  c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
  if meta_path is None:
    deflated = c.compress(bytes(inner)) + c.flush()
  else:
    # Value digits in a stored block of their own: deflate up to them (sync flush: byte aligned, not final), a stored
    # block header (BFINAL 0, BTYPE 00, then LEN and its complement), the digits, then the rest as a new deflate run
    # (no back references across the digits, so changing them changes nothing else)
    v = bytes(inner).find(ovss_seq(ovss)) + len(ovss_seq(ovss)) - len(b'XX\n FF 0A\n')
    if bytes(inner).count(ovss_seq(ovss)) != 1 or inner[v:v + TEMPLATE_DIGITS] != b'%02X' % ovss:
      fail('value digits not found exactly once')
    head = c.compress(bytes(inner[:v])) + c.flush(zlib.Z_SYNC_FLUSH)
    c2 = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    deflated = head + struct.pack('<BHH', 0, TEMPLATE_DIGITS, 0xffff ^ TEMPLATE_DIGITS) + bytes(inner[v:v + TEMPLATE_DIGITS])
    digits_in_gz = 10 + len(deflated) - TEMPLATE_DIGITS
    deflated += c2.compress(bytes(inner[v + TEMPLATE_DIGITS:])) + c2.flush()
  gz = b'\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03' + deflated + struct.pack('<II', zlib.crc32(inner), len(inner) & 0xffffffff)
  if zlib.decompress(gz, 31) != bytes(inner):
    fail('gzip round trip failed')

  new_sec_size = dataoff + len(gz)
  new_file_size = 24 + new_sec_size
  free_end = len(fd)
  old_end = o + fsize
  if any(b != 0xff for b in fd[old_end:free_end]):
    fail('expected free space after the volume file')
  if o + new_file_size > free_end:
    fail('recompressed volume does not fit')
  sec_hdr = bytearray(fd[s:s + dataoff])
  sec_hdr[0:3] = new_sec_size.to_bytes(3, 'little')
  file_hdr = bytearray(fd[o:o + 24])
  file_hdr[20:23] = new_file_size.to_bytes(3, 'little')
  file_hdr[16] = ffs_header_checksum(file_hdr)
  if file_hdr[19] & 0x40:
    fail('outer file has a data checksum; not handled')
  new_region = bytes(file_hdr) + bytes(sec_hdr) + gz
  fd[o:free_end] = new_region + b'\xff' * (free_end - o - len(new_region))
  img[seg_off:seg_off + seg_size] = fd

  # MBN v5 hash table: one SHA-256 per program header, in order; segment 0 is the ELF+phdr headers
  hseg_off = phdrs[1][2]
  table = hseg_off + 0x28
  stock_seg = open(stock_path, 'rb').read()[seg_off:seg_off + seg_size]
  if bytes(img[table + 32 * SEG:table + 32 * (SEG + 1)]) != hashlib.sha256(stock_seg).digest():
    fail('hash table layout not as expected')
  img[table + 32 * SEG:table + 32 * (SEG + 1)] = hashlib.sha256(bytes(fd)).digest()

  open(out_path, 'wb').write(img)
  if meta_path is not None:
    write_template_meta(meta_path, img, inner, v, seg_off + gz_start + digits_in_gz, seg_off + gz_start + len(gz) - 8,
                        (seg_off, seg_size), table + 32 * SEG, ovss)
  print('patched DWO init sequence:')
  print('  before:', old_xml[old_xml.index(b'<DSIInitSequence>'):][:60])
  print('  after: ', new_xml[new_xml.index(b'<DSIInitSequence>'):][:72])
  if voltage:
    print('IBB -3.5 V call: bl at DisplayDxe %#x -> trampoline at %#x' % (hook, cave))
  print('gzip %#x -> %#x bytes; FFS file %#x -> %#x' % (fsize - 24 - dataoff, len(gz), fsize, new_file_size))
  print('out', out_path, len(img), hashlib.sha256(img).hexdigest())


if __name__ == '__main__':
  main()
