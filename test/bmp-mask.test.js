/* eslint-env mocha */

'use strict'

/**
 * Coverage-mask tests, described with the compositing pipeline in mind:
 *
 * A 4x2 mask is keyed in as eight coverage values read off the screen:
 *
 *   255, 255, 127, 127, 0, 0, 0, 0
 *
 * The same coverage has to be reachable three different ways, and every way
 * must round-trip identically through a file, a base64 data: URL and a
 * percent-encoded data: URL:
 *
 *   1. grayscale  - values are gray levels; 0 is opaque black (no holes)
 *   2. alpha      - values are coverage of red; 0 means fully transparent
 *   3. palette    - each value maps to its own distinguishable color-table
 *                   entry (with or without per-entry alpha)
 */

const assert = require('assert')
const { createCanvas, Image } = require('../')

const COVERAGE = [255, 255, 127, 127, 0, 0, 0, 0]

// ---------------------------------------------------------------------------
// Minimal BMP builders (little-endian), one per coverage interpretation
// ---------------------------------------------------------------------------

function u16 (n) {
  return Buffer.from([n & 255, (n >> 8) & 255])
}

function u32 (n) {
  return Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255])
}

function i32 (n) {
  return u32(n >>> 0)
}

function fileHeader (pixelOffset, fileSize) {
  return Buffer.concat([
    Buffer.from('BM'),
    u32(fileSize),
    u16(0), // reserved
    u16(0), // reserved
    u32(pixelOffset)
  ])
}

// 8-bit grayscale through an explicit 256-entry BGR gray-ramp color table:
// index N maps to opaque gray N, so 0 is opaque black (no holes).
function buildGrayscaleBmp (width, height, grays) {
  const dibSize = 40
  const palette = Buffer.alloc(256 * 4)
  for (let i = 0; i < 256; i++) {
    palette[i * 4] = i // blue
    palette[i * 4 + 1] = i // green
    palette[i * 4 + 2] = i // red
    palette[i * 4 + 3] = 0 // reserved
  }
  const pixelOffset = 14 + dibSize + palette.length
  const rowSize = Math.ceil(width / 4) * 4
  const pixels = Buffer.alloc(rowSize * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // BMP rows are stored bottom-up
      pixels[y * rowSize + x] = grays[(height - 1 - y) * width + x]
    }
  }

  const dib = Buffer.concat([
    u32(dibSize),
    i32(width),
    i32(height),
    u16(1), // planes
    u16(8), // bpp
    u32(0), // BI_RGB
    u32(pixels.length),
    u32(2835), u32(2835), // resolution
    u32(256), u32(0) // palette count / important colors
  ])

  return Buffer.concat([
    fileHeader(pixelOffset, pixelOffset + pixels.length),
    dib,
    palette,
    pixels
  ])
}

// 32-bit BI_BITFIELDS (BITMAPV4HEADER): R/G/B pinned to red, A carries the
// coverage value.
function buildAlphaRedBmp (width, height, coverage) {
  const dibSize = 108
  const pixelOffset = 14 + dibSize
  const pixels = Buffer.alloc(width * height * 4)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (height - 1 - y) * width + x
      const i = (y * width + x) * 4
      pixels[i] = 0 // blue
      pixels[i + 1] = 0 // green
      pixels[i + 2] = 255 // red
      pixels[i + 3] = coverage[src] // alpha
    }
  }

  const dib = Buffer.concat([
    u32(dibSize),
    i32(width),
    i32(height),
    u16(1),
    u16(32),
    u32(3), // BI_BITFIELDS
    u32(pixels.length),
    u32(2835), u32(2835),
    u32(0), u32(0),
    // BGRA channel masks
    u32(0x00ff0000), // red
    u32(0x0000ff00), // green
    u32(0x000000ff), // blue
    u32(0xff000000), // alpha
    // Color space type; the parser reads this field byte-reversed, so the
    // on-disk bytes are the little-endian spelling of "Win ".
    Buffer.from(' niW', 'ascii'),
    Buffer.alloc(108 - 40 - 4 * 4 - 4) // remaining CSType payload
  ])

  return Buffer.concat([
    fileHeader(pixelOffset, pixelOffset + pixels.length),
    dib,
    pixels
  ])
}

// Palette entry: [blue, green, red, reserved/alpha]
function paletteEntry (b, g, r, a) {
  return Buffer.from([b, g, r, a])
}

// 8-bit palette BMP. Three distinguishable entries map indices 0..2 onto the
// coverage values 255 / 127 / 0 (white, gray, black).
function buildPaletteBmp (width, height, coverage, withAlpha) {
  const dibSize = 40
  const palette = [
    paletteEntry(255, 255, 255, withAlpha ? 255 : 0), // index 0 <- coverage 255
    paletteEntry(127, 127, 127, withAlpha ? 127 : 0), // index 1 <- coverage 127
    paletteEntry(0, 0, 0, withAlpha ? 0 : 0) // index 2 <- coverage 0
  ]
  const pixelOffset = 14 + dibSize + palette.length * 4
  const rowSize = Math.ceil(width / 4) * 4
  const pixels = Buffer.alloc(rowSize * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = coverage[(height - 1 - y) * width + x]
      const index = value === 255 ? 0 : value === 127 ? 1 : 2
      pixels[y * rowSize + x] = index
    }
  }

  const dib = Buffer.concat([
    u32(dibSize),
    i32(width),
    i32(height),
    u16(1),
    u16(8),
    u32(0), // BI_RGB
    u32(pixels.length),
    u32(2835), u32(2835),
    u32(palette.length),
    u32(0)
  ])

  return Buffer.concat([
    fileHeader(pixelOffset, pixelOffset + pixels.length),
    dib,
    ...palette,
    pixels
  ])
}

// Ordinary 24-bit red/blue plate: left half red, right half blue.
function buildRedBlueBmp (width, height) {
  const dibSize = 40
  const pixelOffset = 14 + dibSize
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixels = Buffer.alloc(rowSize * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * rowSize + x * 3
      const red = x < width / 2
      pixels[i] = red ? 0 : 255 // blue
      pixels[i + 1] = 0 // green
      pixels[i + 2] = red ? 255 : 0 // red
    }
  }

  const dib = Buffer.concat([
    u32(dibSize),
    i32(width),
    i32(height),
    u16(1),
    u16(24),
    u32(0),
    u32(pixels.length),
    u32(2835), u32(2835),
    u32(0), u32(0)
  ])

  return Buffer.concat([
    fileHeader(pixelOffset, pixelOffset + pixels.length),
    dib,
    pixels
  ])
}

// Plain solid-color 24-bit plate (one BGR triplet per pixel).
function buildSolidBmp (width, height, b, g, r) {
  const dibSize = 40
  const pixelOffset = 14 + dibSize
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixels = Buffer.alloc(rowSize * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * rowSize + x * 3
      pixels[i] = b
      pixels[i + 1] = g
      pixels[i + 2] = r
    }
  }

  const dib = Buffer.concat([
    u32(dibSize),
    i32(width),
    i32(height),
    u16(1),
    u16(24),
    u32(0),
    u32(pixels.length),
    u32(2835), u32(2835),
    u32(0), u32(0)
  ])

  return Buffer.concat([
    fileHeader(pixelOffset, pixelOffset + pixels.length),
    dib,
    pixels
  ])
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function load (source) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = source
  })
}

function drawToImageData (img) {
  const ctx = createCanvas(img.width, img.height).getContext('2d')
  ctx.drawImage(img, 0, 0)
  return ctx.getImageData(0, 0, img.width, img.height).data
}

function percentEncode (buf) {
  // Encode every byte so the body is unambiguously percent-encoded, including
  // bytes that would otherwise break URI parsing.
  let out = ''
  for (const byte of buf) {
    out += '%' + byte.toString(16).padStart(2, '0').toUpperCase()
  }
  return out
}

function base64DataUrl (buf, mime = 'image/bmp') {
  return `data:${mime};base64,${buf.toString('base64')}`
}

function percentDataUrl (buf, mime = 'image/bmp') {
  return `data:${mime},${percentEncode(buf)}`
}

// Expected RGBA output for the grayscale reading of the mask.
function expectedGrayscale (coverage) {
  const out = []
  for (const v of coverage) out.push(v, v, v, 255)
  return out
}

// Expected RGBA output for the alpha-red reading of the mask. The decoder
// stores premultiplied ARGB and an initially transparent canvas stays black
// underneath, so after drawImage a semi/fully transparent cell keeps its
// premultiplied channels: red 255 at alpha 255/127, (0,0,0,0) at the holes.
function expectedAlphaRed (coverage) {
  const out = []
  for (const a of coverage) {
    out.push(a === 0 ? 0 : 255, 0, 0, a)
  }
  return out
}

describe('BMP coverage mask', function () {
  it('grayscale reading: coverage values become opaque gray cells', async function () {
    const bmp = buildGrayscaleBmp(4, 2, COVERAGE)
    const img = await load(bmp)

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 2)
    assert.strictEqual(String(drawToImageData(img)), String(expectedGrayscale(COVERAGE)))
  })

  it('alpha reading: coverage values become red at varying opacity, 0 is a hole', async function () {
    const bmp = buildAlphaRedBmp(4, 2, COVERAGE)
    const img = await load(bmp)

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 2)
    assert.strictEqual(String(drawToImageData(img)), String(expectedAlphaRed(COVERAGE)))
  })

  it('palette reading: each coverage value lands in its own color-table entry', async function () {
    const bmp = buildPaletteBmp(4, 2, COVERAGE, false)
    const img = await load(bmp)

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 2)
    // Opaque palette: the three entries stay visually distinguishable.
    assert.strictEqual(
      String(drawToImageData(img)),
      String(expectedGrayscale(COVERAGE))
    )
  })

  it('palette alpha: reserved bytes carry per-entry alpha once any is non-zero', async function () {
    const bmp = buildPaletteBmp(4, 2, COVERAGE, true)
    const img = await load(bmp)

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 2)

    const data = Array.from(drawToImageData(img))
    data.forEach((_, i) => {
      if (i % 4 !== 3) return
      // Palette alpha mirrors the original coverage, so the bottom row is a
      // hole instead of an opaque black wall.
      assert.strictEqual(data[i], COVERAGE[i >> 2])
    })
  })

  it('all-zero reserved palette bytes stay fully opaque', async function () {
    const bmp = buildPaletteBmp(4, 2, COVERAGE, false)
    const img = await load(bmp)
    const data = Array.from(drawToImageData(img))

    for (let i = 3; i < data.length; i += 4) {
      assert.strictEqual(data[i], 255)
    }
  })

  it('base64 and percent-encoded data URLs of the same bytes open as the same image', async function () {
    const bmp = buildGrayscaleBmp(4, 2, COVERAGE)

    const fromBase64 = await load(base64DataUrl(bmp))
    const fromPercent = await load(percentDataUrl(bmp))

    for (const img of [fromBase64, fromPercent]) {
      assert.strictEqual(img.width, 4)
      assert.strictEqual(img.height, 2)
    }

    assert.strictEqual(
      String(drawToImageData(fromBase64)),
      String(drawToImageData(fromPercent))
    )
    assert.strictEqual(String(drawToImageData(fromBase64)), String(expectedGrayscale(COVERAGE)))
  })

  it('percent body no longer opens as a 0x0 image', async function () {
    const bmp = buildAlphaRedBmp(4, 2, COVERAGE)
    const img = await load(percentDataUrl(bmp))

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 2)
    assert.strictEqual(String(drawToImageData(img)), String(expectedAlphaRed(COVERAGE)))
  })

  it('the three readings keep the same width, height and first cell', async function () {
    const gray = await load(buildGrayscaleBmp(4, 2, COVERAGE))
    const alpha = await load(buildAlphaRedBmp(4, 2, COVERAGE))
    const indexed = await load(buildPaletteBmp(4, 2, COVERAGE, true))

    for (const img of [gray, alpha, indexed]) {
      assert.strictEqual(img.width, 4)
      assert.strictEqual(img.height, 2)
    }

    // Full-coverage first cell is solid in every reading: white for the
    // grayscale and palette paths, opaque red for the alpha path.
    assert.deepStrictEqual(Array.from(drawToImageData(gray).slice(0, 4)), [255, 255, 255, 255])
    assert.deepStrictEqual(Array.from(drawToImageData(alpha).slice(0, 4)), [255, 0, 0, 255])
    assert.deepStrictEqual(Array.from(drawToImageData(indexed).slice(0, 4)), [255, 255, 255, 255])
  })

  it('red/blue plate keeps its two halves regardless of the mask reading', async function () {
    const bmp = buildRedBlueBmp(4, 2)
    const img = await load(bmp)
    const data = Array.from(drawToImageData(img))

    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 4; x++) {
        const i = (y * 4 + x) * 4
        const expected = x < 2
          ? [255, 0, 0, 255]
          : [0, 0, 255, 255]
        assert.deepStrictEqual(data.slice(i, i + 4), expected)
      }
    }
  })

  it('a pure-blue plate decodes as sixteen solid blue cells', async function () {
    // A separate 4x4 plate at offset (8, 2) in the scene, untouched by mask
    // coverage: sixteen (0, 0, 255) pixels.
    const bmp = buildSolidBmp(4, 4, 255, 0, 0)
    const img = await load(bmp)
    const data = Array.from(drawToImageData(img))

    assert.strictEqual(img.width, 4)
    assert.strictEqual(img.height, 4)
    assert.strictEqual(data.length, 16 * 4)
    for (let p = 0; p < 16; p++) {
      assert.deepStrictEqual(data.slice(p * 4, p * 4 + 4), [0, 0, 255, 255])
    }
  })
})
