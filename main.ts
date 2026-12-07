// news-image-20261207 entry: copy the validated front-page PNG to the output.
//
// The image (entry.png, next to this file) is a 1024x1024 newspaper front
// page for Monday, 7 December 2026, drawn with PIL. This program checks the
// file is a whole, well-formed PNG and then copies it, byte for byte, to
// $MAKEFUN_OUTPUT_DIR/entry.png. No network. Deterministic: two runs write
// identical bytes.
//
// Validation: PNG signature, IHDR header fields, every chunk length fits
// inside the file, the IDAT payloads inflate with zlib to exactly the size
// the header promises, and IEND is the final chunk with nothing after it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "entry.png");
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const OUT = join(OUT_DIR, "entry.png");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_BYTES = 1048576;
const MAX_SIDE = 1024;

function fail(message) {
  throw new Error("entry.png failed validation: " + message);
}

function readU32(buf, off) {
  return buf.readUInt32BE(off);
}

// Channels per colour type (PNG spec): 0 grey, 2 RGB, 3 palette, 4 grey+alpha, 6 RGBA.
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function validatePng(bytes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    fail("not a PNG (bad signature)");
  }
  if (bytes.length > MAX_BYTES) {
    fail("file is " + bytes.length + " bytes, over the 1 MiB cap");
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  let seenIhdr = false;
  let seenIend = false;
  const idatParts = [];

  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) {
      fail("chunk header runs past the end of the file");
    }
    const length = readU32(bytes, pos);
    const type = bytes.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      fail("chunk " + type + " runs past the end of the file");
    }
    const data = bytes.subarray(dataStart, dataEnd);

    if (!seenIhdr) {
      if (type !== "IHDR") {
        fail("first chunk is " + type + ", not IHDR");
      }
      if (length !== 13) {
        fail("IHDR is " + length + " bytes, expected 13");
      }
      width = readU32(data, 0);
      height = readU32(data, 4);
      bitDepth = data[8];
      colourType = data[9];
      if (width === 0 || height === 0 || width > MAX_SIDE || height > MAX_SIDE) {
        fail("dimensions " + width + "x" + height + " exceed 1024x1024");
      }
      if (![1, 2, 4, 8, 16].includes(bitDepth)) {
        fail("unsupported bit depth " + bitDepth);
      }
      if (!(colourType in CHANNELS)) {
        fail("unsupported colour type " + colourType);
      }
      if (data[10] !== 0 || data[11] !== 0) {
        fail("unsupported compression or filter method");
      }
      // Only non-interlaced images: the inflate-size and filter-byte math
      // below assumes one scanline per row, which Adam7 does not have.
      if (data[12] !== 0) {
        fail("unsupported interlace method " + data[12]);
      }
      seenIhdr = true;
    } else if (type === "IDAT") {
      if (length === 0) {
        fail("empty IDAT chunk");
      }
      idatParts.push(data);
    } else if (type === "IEND") {
      if (length !== 0) {
        fail("IEND carries " + length + " bytes, expected 0");
      }
      seenIend = true;
      pos = dataEnd + 4;
      break;
    }
    pos = dataEnd + 4;
  }

  if (!seenIhdr) {
    fail("no IHDR chunk");
  }
  if (!seenIend) {
    fail("no IEND chunk (file is truncated)");
  }
  if (pos !== bytes.length) {
    fail(bytes.length - pos + " trailing bytes after IEND");
  }
  if (idatParts.length === 0) {
    fail("no IDAT chunk (no image data)");
  }

  // Inflate the image data and check it is exactly the size the header
  // promises: one filter byte plus one row of pixels per scanline. Cap the
  // output at that size so a hostile stream cannot expand past it.
  const bitsPerPixel = CHANNELS[colourType] * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const expected = height * (1 + rowBytes);
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idatParts), { maxOutputLength: expected });
  } catch (err) {
    fail("IDAT payload does not inflate: " + err.message);
  }
  if (raw.length !== expected) {
    fail(
      "inflated image data is " + raw.length + " bytes, header promises " + expected,
    );
  }
  // Every scanline starts with a filter byte, and only filters 0-4 exist.
  // A file whose data inflates to the right length but carries an
  // impossible filter byte is not a well-formed image.
  const stride = 1 + rowBytes;
  for (let row = 0; row < height; row++) {
    const filter = raw[row * stride];
    if (filter > 4) {
      fail("scanline " + row + " has filter byte " + filter);
    }
  }
  return { width, height, bitDepth, colourType };
}

const bytes = readFileSync(SRC);
const info = validatePng(bytes);
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT, bytes);
const written = readFileSync(OUT);
if (!written.equals(bytes)) {
  throw new Error("output copy differs from entry.png");
}
console.log(
  "wrote " + OUT + " (" + bytes.length + " bytes, " +
  info.width + "x" + info.height + ", bit depth " + info.bitDepth +
  ", colour type " + info.colourType + ")",
);
