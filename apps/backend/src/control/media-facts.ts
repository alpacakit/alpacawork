import { closeSync, readSync } from 'node:fs';
import { fileFormat } from '@alpacawork/contract/file-formats';
import { platform } from '@alpacawork/core';
import { svgSize } from './svg.js';
import { mp4Facts, webmFacts } from './video-facts.js';

/** Width and height in pixels, as a browser gives them once it has loaded the picture; an SVG that states none is `svgSize`'s to size. */
export type PictureSize = [width: number, height: number];
/** What a picture or video says of itself before it is decoded: its size, and how long a video plays. */
export type MediaFacts = { pixels?: PictureSize; seconds?: number };
/** The bytes at `offset`, or fewer where the file ends. */
export type Read = (offset: number, length: number) => Buffer;

/** As far as any format read here states its size, a JPEG's and an SVG's aside. */
const HEAD = 30;

/** How many segments of a JPEG, padding included, or chunks of a PNG are stepped over at most: cameras and editors write a few dozen. */
const STEPS = 128;
/** As far as an EXIF block is read: its first directory, which holds the orientation, stands at its start. */
const EXIF_HEAD = 4096;
/** As far as an SVG's root is looked for: editors keep a copy of their own document in it, or before it. */
const SVG_HEAD = 4 * 1024 * 1024;

/** EXIF orientations 5 to 8 lay a picture on its side, and browsers draw it upright. One that cannot be read says nothing. */
function exifOnSide(tiff: Buffer): boolean {
  if (tiff.length < 8) return false;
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
  for (let offset = 2, step = 0; step < STEPS; step++) {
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
    if (marker === 0xe1) {
      const segment = read(offset + 4, Math.min(length - 2, EXIF_HEAD));
      onSide ||= segment.toString('latin1', 0, 6) === 'Exif\0\0' && exifOnSide(segment.subarray(6));
    }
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

/** The size stands at the start; the orientation in a chunk of its own, which counts where it comes before the picture. */
function pngSize(head: Buffer, read: Read): PictureSize | undefined {
  if (head.toString('latin1', 12, 16) !== 'IHDR') return;
  const width = head.readUInt32BE(16), height = head.readUInt32BE(20);
  for (let offset = 8, step = 0; step < STEPS; step++) {
    const chunk = read(offset, 8);
    if (chunk.length < 8) break;
    const length = chunk.readUInt32BE(0), type = chunk.toString('latin1', 4);
    if (type === 'IDAT') break;
    if (type === 'eXIf') return exifOnSide(read(offset + 8, Math.min(length, EXIF_HEAD))) ? [height, width] : [width, height];
    offset += length + 12;
  }
  return [width, height];
}

const sizeIn: Partial<Record<string, (head: Buffer, read: Read) => PictureSize | undefined>> = {
  png: pngSize, apng: pngSize, jpeg: jpegSize, webp: webpSize,
  gif: head => head.toString('latin1', 0, 3) === 'GIF' ? [head.readUInt16LE(6), head.readUInt16LE(8)] : undefined,
  // The header of the oldest kind (12 bytes) states its sides in another form.
  bmp: head => head.toString('latin1', 0, 2) === 'BM' && head.readUInt32LE(14) >= 40 ? [head.readInt32LE(18), Math.abs(head.readInt32LE(22))] : undefined,
  svg: (_head, read) => svgSize((offset, length) => read(offset, Math.min(length, Math.max(0, SVG_HEAD - offset)))),
};

const videoIn: Partial<Record<string, (head: Buffer, read: Read) => MediaFacts>> = { mp4: mp4Facts, mov: mp4Facts, webm: webmFacts };

/**
 * What a picture's or video's own header states, read without decoding it. Empty for a format whose header is not read
 * here, and for a file that is not what its name says or cannot be read: a browser then finds out as it loads it.
 * `name` tells the format of a file stored under another name.
 */
export function mediaFacts(path: string, name = path): MediaFacts {
  const format = fileFormat(name)?.id ?? '', sizeOf = sizeIn[format], factsOf = videoIn[format];
  if (!sizeOf && !factsOf) return {};
  let fd = -1;
  try {
    fd = platform.files.openReadOnly(path);
    const read: Read = (offset, length) => {
      const bytes = Buffer.alloc(length);
      return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
    };
    const head = read(0, HEAD);
    const { pixels, seconds }: MediaFacts = sizeOf ? { pixels: sizeOf(head, read) } : factsOf!(head, read);
    return { ...pixels?.every(side => side >= 1) && { pixels }, ...seconds && Number.isFinite(seconds) && { seconds } };
  } catch { return {}; } finally { if (fd >= 0) closeSync(fd); }
}
