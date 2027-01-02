import type { MediaFacts, Read } from './media-facts.js';

/** How many boxes of an MP4, or elements of a WebM, are stepped over at most on the way to the one that describes the video. */
const STEPS = 256;
/** As far into one of those as is read: what is looked for stands at its start, before the tables of a long recording. */
const PART = 64 * 1024;

type Box = { type: string; start: number; end: number };
/** The boxes standing side by side from `start`, each stepped over by the length it states. */
function* boxes(read: Read, start: number, end: number): Generator<Box> {
  for (let offset = start, step = 0; offset + 8 <= end && step < STEPS; step++) {
    const head = read(offset, 16);
    if (head.length < 8) return;
    const short = head.readUInt32BE(0);
    if (short === 1 && head.length < 16) return;
    const header = short === 1 ? 16 : 8;
    const length = short === 1 ? Number(head.readBigUInt64BE(8)) : short === 0 ? end - offset : short;
    if (length < header) return;
    yield { type: head.toString('latin1', 4, 8), start: offset + header, end: Math.min(end, offset + length) };
    offset += length;
  }
}
const boxIn = (read: Read, box: Box | undefined, type: string): Box | undefined => {
  if (box) for (const each of boxes(read, box.start, box.end)) if (each.type === type) return each;
};

/** An MP4 or QuickTime file describes itself in one box, before its pictures or after them. */
export function mp4Facts(_head: Buffer, read: Read): MediaFacts {
  const facts: MediaFacts = {};
  const movie = boxIn(read, { type: '', start: 0, end: Number.MAX_SAFE_INTEGER }, 'moov');
  if (!movie) return facts;
  for (const box of boxes(read, movie.start, movie.end)) {
    if (box.type === 'mvhd') {
      const body = read(box.start, 32), long = body[0] === 1;
      const scale = body.readUInt32BE(long ? 20 : 12), length = long ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
      // All ones says the length is not known.
      if (scale && length && length < (long ? 2 ** 63 : 0xffffffff)) facts.seconds = length / scale;
    }
    if (box.type !== 'trak' || facts.pixels) continue;
    const handler = boxIn(read, boxIn(read, box, 'mdia'), 'hdlr'), header = boxIn(read, box, 'tkhd');
    if (!handler || !header || read(handler.start + 8, 4).toString('latin1') !== 'vide') continue;
    const body = read(header.start, 96), matrix = body[0] === 1 ? 52 : 40;
    // The sides are in 1/65536 of a pixel; a phone's upright recording is stored on its side with a matrix that turns it.
    const width = Math.round(body.readUInt32BE(matrix + 36) / 65536), height = Math.round(body.readUInt32BE(matrix + 40) / 65536);
    const onSide = body.readInt32BE(matrix) === 0 && body.readInt32BE(matrix + 4) !== 0;
    facts.pixels = onSide ? [height, width] : [width, height];
  }
  return facts;
}

type Element = { id: number; start: number; end: number };
/** A number whose length its first byte tells. An ID keeps the mark of its length; a size of all ones is one not written. */
function vint(bytes: Buffer, at: number, id = false): { value: number; length: number } | undefined {
  const first = bytes[at];
  if (!first) return;
  const length = Math.clz32(first) - 23;
  if (at + length > bytes.length) return;
  let value = id ? first : first & 0xff >> length, unknown = !id && value === 0xff >> length;
  for (let i = 1; i < length; i++) { value = value * 256 + bytes[at + i]!; unknown &&= bytes[at + i] === 0xff; }
  return { value: unknown ? Infinity : value, length };
}
function* elements(read: Read, start: number, end: number): Generator<Element> {
  for (let offset = start, step = 0; offset < end && step < STEPS; step++) {
    const head = read(offset, 12), id = vint(head, 0, true), size = id && vint(head, id.length);
    if (!id || !size) return;
    const body = offset + id.length + size.length;
    yield { id: id.value, start: body, end: Math.min(end, body + size.value) };
    offset = body + size.value;
  }
}
const WEBM = { segment: 0x18538067, cluster: 0x1f43b675, info: 0x1549a966, scale: 0x2ad7b1, duration: 0x4489,
  tracks: 0x1654ae6b, track: 0xae, video: 0xe0, width: 0xb0, height: 0xba, shownWidth: 0x54b0, shownHeight: 0x54ba, shownUnit: 0x54b2 } as const;

/** A WebM file describes itself before its first pictures. One recorded live may not state how long it is. */
export function webmFacts(_head: Buffer, read: Read): MediaFacts {
  const facts: MediaFacts = {};
  /** The numbers of an element's own children, by ID. */
  const values = ({ start, end }: Element) => {
    const found = new Map<number, number>();
    for (const each of elements(read, start, Math.min(end, start + PART))) {
      const bytes = read(each.start, Math.min(8, each.end - each.start));
      found.set(each.id, each.id !== WEBM.duration ? [...bytes].reduce((sum, byte) => sum * 256 + byte, 0)
        : bytes.length === 8 ? bytes.readDoubleBE(0) : bytes.length === 4 ? bytes.readFloatBE(0) : 0);
    }
    return found;
  };
  for (const segment of elements(read, 0, Number.MAX_SAFE_INTEGER)) {
    if (segment.id !== WEBM.segment) continue;
    for (const part of elements(read, segment.start, segment.end)) {
      if (part.id === WEBM.cluster) return facts;
      if (part.id === WEBM.info) {
        const info = values(part), length = info.get(WEBM.duration);
        if (length) facts.seconds = length * (info.get(WEBM.scale) ?? 1_000_000) / 1e9;
      }
      if (part.id !== WEBM.tracks) continue;
      for (const track of elements(read, part.start, part.end)) {
        if (track.id !== WEBM.track || facts.pixels) continue;
        for (const each of elements(read, track.start, track.end)) {
          if (each.id !== WEBM.video) continue;
          const video = values(each), width = video.get(WEBM.width), height = video.get(WEBM.height);
          // A shown size in another unit than pixels is a shape, which the stored size is taken for.
          const shown = !video.get(WEBM.shownUnit);
          if (width && height) facts.pixels = [shown && video.get(WEBM.shownWidth) || width, shown && video.get(WEBM.shownHeight) || height];
        }
      }
    }
    return facts;
  }
  return facts;
}
