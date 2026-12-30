import { closeSync, readSync } from 'node:fs';
import { fileFormat } from '@alpacawork/contract/file-formats';
import { platform } from '@alpacawork/core';
import { svgSize } from './svg.js';

/** Width and height in pixels, as a browser gives them once it has loaded the picture; an SVG that states none is `svgSize`'s to size. */
export type PictureSize = [width: number, height: number];
/** The bytes at `offset`, or fewer where the file ends. */
export type Read = (offset: number, length: number) => Buffer;

/** As far as any format read here states its size, a JPEG's and an SVG's aside. */
const HEAD = 30;

/** How many segments of a JPEG are stepped over at most, padding included: cameras and editors write a few dozen. */
const JPEG_STEPS = 128;
/** As far as an EXIF segment is read: its first directory, which holds the orientation, stands at its start. */
const EXIF_HEAD = 4096;
/** As far as an SVG's root is looked for: editors keep a copy of their own document in it, or before it. */
const SVG_HEAD = 4 * 1024 * 1024;

/** EXIF orientations 5 to 8 lay a picture on its side, and browsers draw it upright. One that cannot be read says nothing. */
function exifOnSide(segment: Buffer): boolean {
  const tiff = segment.subarray(6);
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0' || tiff.length < 8) return false;
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const short = (at: number) => little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const entries = (little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)) + 2;
  for (let entry = entries; entry + 12 <= tiff.length && entry < entries + short(entries - 2) * 12; entry += 12)
    if (short(entry) === 0x0112) return short(entry + 8) >= 5 && short(entry + 8) <= 8;
  return false;
}

/** The size stands in the frame header, after segments of any length (a profile, a thumbnail), which are stepped over. */
function jpegSize(_head: Buffer, read: Read): PictureSize | undefined {
  let onSide = false;
  for (let offset = 2, step = 0; step < JPEG_STEPS; step++) {
    const segment = read(offset, 9);
    if (segment[0] !== 0xff) return;
    const marker = segment[1]!;
    if (marker === 0xff) { offset++; continue; }
    const length = segment.readUInt16BE(2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = segment.readUInt16BE(5), width = segment.readUInt16BE(7);
      return onSide ? [height, width] : [width, height];
    }
    if (marker === 0xda || length < 2) return;
    if (marker === 0xe1) onSide ||= exifOnSide(read(offset + 4, Math.min(length - 2, EXIF_HEAD)));
    offset += 2 + length;
  }
}

function webpSize(head: Buffer): PictureSize | undefined {
  switch (head.toString('latin1', 12, 16)) {
    case 'VP8 ': return [head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff];
    case 'VP8L': { const bits = head.readUInt32LE(21); return [(bits & 0x3fff) + 1, (bits >>> 14 & 0x3fff) + 1]; }
    case 'VP8X': return [head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1];
  }
}

const pngSize = (head: Buffer): PictureSize | undefined =>
  head.toString('latin1', 12, 16) === 'IHDR' ? [head.readUInt32BE(16), head.readUInt32BE(20)] : undefined;

const sizeIn: Partial<Record<string, (head: Buffer, read: Read) => PictureSize | undefined>> = {
  png: pngSize, apng: pngSize, jpeg: jpegSize, webp: webpSize,
  gif: head => head.toString('latin1', 0, 3) === 'GIF' ? [head.readUInt16LE(6), head.readUInt16LE(8)] : undefined,
  // The header of the oldest kind (12 bytes) states its sides in another form.
  bmp: head => head.toString('latin1', 0, 2) === 'BM' && head.readUInt32LE(14) >= 40 ? [head.readInt32LE(18), Math.abs(head.readInt32LE(22))] : undefined,
  svg: (_head, read) => svgSize((offset, length) => read(offset, Math.min(length, Math.max(0, SVG_HEAD - offset)))),
};

/**
 * The size a picture's own header states, read without decoding it. Undefined for a format whose header is not read
 * here, and for a file that is not what its name says or cannot be read: a browser then finds out as it loads it.
 * `name` tells the format of a file stored under another name.
 */
export function pictureSize(path: string, name = path): PictureSize | undefined {
  const sizeOf = sizeIn[fileFormat(name)?.id ?? ''];
  if (!sizeOf) return;
  let fd = -1;
  try {
    fd = platform.files.openReadOnly(path);
    const read: Read = (offset, length) => {
      const bytes = Buffer.alloc(length);
      return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
    };
    const size = sizeOf(read(0, HEAD), read);
    return size?.every(side => side >= 1) ? size : undefined;
  } catch { return undefined; } finally { if (fd >= 0) closeSync(fd); }
}
