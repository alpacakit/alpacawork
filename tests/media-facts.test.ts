import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaFacts } from '@alpacawork/backend/test-dist/control/media-facts.js';

/** The first 30 bytes an encoder wrote for a picture of 300 by 200. */
const heads = [
  ['a.png', 'iVBORw0KGgoAAAANSUhEUgAAASwAAADICAIAAADd'],
  ['a.apng', 'iVBORw0KGgoAAAANSUhEUgAAASwAAADICAIAAADd'],
  ['a.gif', 'R0lGODdhLAHIAIAAAAAAAAAAACwAAAAALAHIAEAI'],
  ['a.bmp', 'Qk1WvwIAAAAAADYAAAAoAAAALAEAAMgAAAABABgA'],
  ['lossy.webp', 'UklGRqYAAABXRUJQVlA4IJoAAABwEACdASosAcgA'],
  ['lossless.webp', 'UklGRiIAAABXRUJQVlA4TBYAAAAvK8ExAAcQEf0P'],
  ['extended.webp', 'UklGRtoAAABXRUJQVlA4WAoAAAAIAAAAKwEAxwAA'],
] as const;

/** An EXIF block that tells an orientation. */
function exif(orientation: number, little = false): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write(little ? 'II' : 'MM', 'latin1');
  const put = (at: number, value: number, bytes: number) => little ? tiff.writeUIntLE(value, at, bytes) : tiff.writeUIntBE(value, at, bytes);
  put(2, 42, 2); put(4, 8, 4); put(8, 1, 2); put(10, 0x0112, 2); put(12, 3, 2); put(14, 1, 4); put(18, orientation, 2);
  return tiff;
}

/** A JPEG's own headers: a profile longer than one read, EXIF with the orientation given, then the frame of 300 by 200. */
function jpeg(orientation: number, little = false): Buffer {
  const segment = (marker: number, body: Buffer) => {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(body.length + 2);
    return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
  };
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe2, Buffer.alloc(60_000)),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exif(orientation, little)])), Buffer.from([0xff]),
    segment(0xc4, Buffer.alloc(20)), segment(0xc2, Buffer.from([8, 0, 200, 300 >> 8, 300 & 255, 3]))]);
}

/** A PNG of 300 by 200 as far as its picture, with these chunks between its header and that. */
function png(...chunks: [type: string, body: Buffer][]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(300, 0); header.writeUInt32BE(200, 4);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), ...([['IHDR', header], ...chunks] as const).flatMap(([type, body]) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return [length, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)];
  })]);
}

function fixture(t: { after(callback: () => void): void }) {
  const folder = mkdtempSync(join(tmpdir(), 'media-facts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return (name: string, bytes: Uint8Array) => { writeFileSync(join(folder, name), bytes); return mediaFacts(join(folder, name)).pixels; };
}

test('a picture\'s size is read from the header of each format', t => {
  const sizeOf = fixture(t);
  for (const [name, head] of heads) assert.deepEqual(sizeOf(name, Buffer.from(head, 'base64')), [300, 200], name);
  assert.deepEqual(sizeOf('upright.jpg', jpeg(1)), [300, 200]);
  for (const little of [false, true]) assert.deepEqual(sizeOf('on-its-side.jpeg', jpeg(6, little)), [200, 300], 'as browsers draw it');
  const picture = ['IDAT', Buffer.alloc(100)] as [string, Buffer], profile = ['iCCP', Buffer.alloc(60_000)] as [string, Buffer];
  assert.deepEqual(sizeOf('upright.png', png(profile, ['eXIf', exif(3)], picture)), [300, 200]);
  for (const little of [false, true]) assert.deepEqual(sizeOf('on-its-side.png', png(profile, ['eXIf', exif(6, little)], picture)), [200, 300], 'as browsers draw it');
  assert.deepEqual(sizeOf('broken-exif.png', png(['eXIf', Buffer.from('MM')], picture)), [300, 200]);
  assert.deepEqual(sizeOf('told-late.png', png(picture, ['eXIf', exif(6)])), [300, 200]);
});

test('an SVG has the size it states, or its viewBox where a browser would show it smaller, whatever stands before its root', t => {
  const sizeOf = fixture(t), svg = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`;
  // Each as Chromium's naturalWidth and naturalHeight, but for a viewBox larger than the 300 by 150 Chromium fits it in.
  for (const [attributes, size] of [
    ['width="24" height="24"', [24, 24]], ['width="640" height="200" viewBox="0 0 64 20"', [640, 200]], ['width=" 24 " height="24PX"', [24, 24]],
    ['width="1in" height="2cm"', [96, 76]], ['width="10mm" height="12pt"', [38, 16]], ['width="2em" height="1pc"', [32, 16]],
    ['width="24.4" height="24.6"', [24, 25]], ['width="1e2" height="+10"', [100, 10]],
    ['viewBox="0 0 32 32"', [150, 150]], ['viewBox="0 0 640 200"', [640, 200]], ['viewBox="0 0 200 640"', [200, 640]], ['viewBox="0,0,33,17"', [291, 150]],
    ['width="100%" style="max-width: 800px" viewBox="0 0 800 400"', [800, 400]], ['width="64" viewBox="0 0 32 16"', [64, 32]],
    ['height="64" viewBox="0 0 32 16"', [128, 64]], ['width="10" height="50%" viewBox="0 0 4 2"', [10, 5]],
    ['width="64"', [64, 150]], ['height="64"', [300, 64]], ['', [300, 150]], ['viewBox="0 0 0 10"', [300, 150]], ['width="1e999" height="10"', [300, 10]],
  ] as const) assert.deepEqual(sizeOf('drawing.svg', Buffer.from(svg(attributes))), size, attributes);
  const before = `<?xml version="1.0"?>\n<!-- ${'made by hand '.repeat(20_000)} -->\n`;
  assert.deepEqual(sizeOf('late-root.svg', Buffer.from(`${before}${svg('width="24" height="24"')}`)), [24, 24]);
  assert.deepEqual(sizeOf('own-copy.svg', Buffer.from(svg(`width="24" height="24" content="${'copy '.repeat(200_000)}"`))), [24, 24]);
  assert.deepEqual(sizeOf('utf-16.svg', Buffer.from(`\uFEFF${svg('width="24" height="24"')}`, 'utf16le')), [24, 24]);
  for (const text of ['', 'plain text', '<html/>', '<svg width="24" height="24"/>', '<svg xmlns="http://www.w3.org/2000/svg" width="24'])
    assert.equal(sizeOf('broken.svg', Buffer.from(text)), undefined, text);
  const from = performance.now();
  assert.equal(sizeOf('no-root.svg', Buffer.from(`<!--${' '.repeat(50_000_000)}`)), undefined);
  assert(performance.now() - from < 1000, 'the search for the root ends');
});

test('a JPEG whose EXIF is broken still has its size, and one that only goes on is given up at once', t => {
  const sizeOf = fixture(t), whole = jpeg(6);
  const broken = Buffer.from(whole);
  broken.writeUInt32BE(0xffffffff, broken.indexOf('Exif') + 10);
  assert.deepEqual(sizeOf('broken-exif.jpg', broken), [300, 200]);
  const from = performance.now();
  assert.equal(sizeOf('padding.jpg', Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(5_000_000, 0xff)])), undefined);
  assert.equal(sizeOf('segments.jpg', Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(5_000_000, Buffer.from([0xff, 0xe2, 0, 2]))])), undefined);
  assert(performance.now() - from < 1000, 'without a limit these take seconds');
});

test('a file cut short, of another format or gone has no size, and does not fail', t => {
  const sizeOf = fixture(t), whole = jpeg(1);
  for (const [name, head] of heads) assert.equal(sizeOf(name, Buffer.from(head, 'base64').subarray(0, 8)), undefined, name);
  for (const length of [0, 1, 2, 5, 60_010, whole.length - 3]) assert.equal(sizeOf('cut.jpg', whole.subarray(0, length)), undefined, String(length));
  const old = Buffer.alloc(30);
  old.write('BM', 'latin1'); old.writeUInt32LE(12, 14); old.writeUInt16LE(300, 18); old.writeUInt16LE(200, 20); old.fill(1, 22);
  assert.equal(sizeOf('oldest-kind.bmp', old), undefined);
  assert.equal(sizeOf('really-a-gif.png', Buffer.from(heads[2][1], 'base64')), undefined);
  assert.equal(sizeOf('notes.md', Buffer.from('# Notes')), undefined);
  assert.deepEqual(mediaFacts(join(tmpdir(), 'media-facts-absent', 'a.png')), {});
});

const u32 = (...values: number[]) => { const bytes = Buffer.alloc(values.length * 4); values.forEach((value, i) => bytes.writeUInt32BE(value >>> 0, i * 4)); return bytes; };
const box = (type: string, ...body: Buffer[]) => { const content = Buffer.concat(body); return Buffer.concat([u32(content.length + 8), Buffer.from(type, 'latin1'), content]); };
const UPRIGHT = [1, 0, 0, 0, 1, 0, 0, 0, 1], TURNED = [0, 1, 0, -1, 0, 0, 0, 0, 1];
const track = (kind: string, width: number, height: number, matrix = UPRIGHT) => box('trak',
  box('tkhd', u32(0, 0, 0, 1, 0, 0, 0, 0, 0, 0), u32(...matrix.map(value => value * 65536)), u32(width * 65536, height * 65536)),
  box('mdia', box('mdhd', Buffer.alloc(24)), box('hdlr', u32(0, 0), Buffer.from(kind, 'latin1'), Buffer.alloc(13))));
const movie = (length: number, ...tracks: Buffer[]) => box('moov', box('mvhd', u32(0, 0, 0, 1000, length), Buffer.alloc(80)), ...tracks);
const element = (id: string, ...body: Buffer[]) => { const content = Buffer.concat(body), size = Buffer.alloc(4); size.writeUInt32BE(0x10000000 + content.length); return Buffer.concat([Buffer.from(id, 'hex'), size, content]); };

test('a video tells its size and length, wherever in the file it describes itself', t => {
  const folder = mkdtempSync(join(tmpdir(), 'media-facts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const factsOf = (name: string, ...parts: Buffer[]) => { writeFileSync(join(folder, name), Buffer.concat(parts)); return mediaFacts(join(folder, name)); };
  const type = box('ftyp', Buffer.from('isom')), pictures = box('mdat', Buffer.alloc(3_000_000));
  const facts = { pixels: [300, 200], seconds: 12.5 };
  assert.deepEqual(factsOf('first.mp4', type, movie(12_500, track('vide', 300, 200)), pictures), facts);
  assert.deepEqual(factsOf('last.mov', type, pictures, movie(12_500, track('soun', 0, 0), track('vide', 300, 200))), facts);
  assert.deepEqual(factsOf('on-its-side.mp4', type, movie(12_500, track('vide', 300, 200, TURNED))), { ...facts, pixels: [200, 300] }, 'as browsers draw it');
  assert.deepEqual(factsOf('words-first.mp4', type, movie(0, track('sbtl', 40, 10), track('vide', 300, 200))), { pixels: [300, 200] });
  assert.deepEqual(factsOf('live.mp4', type, movie(0xffffffff, track('vide', 300, 200))), { pixels: [300, 200] });
  const long = Buffer.concat([u32(1), Buffer.from('mdat'), u32(0, 1016), Buffer.alloc(1000)]);
  assert.deepEqual(factsOf('long-form.mp4', type, long, movie(12_500, track('vide', 300, 200))), facts);
  for (const broken of [[], [type], [type, pictures], [type, movie(12_500).subarray(0, 30)], [u32(0, 0, 0, 0)], [Buffer.alloc(1_000_000)]])
    assert.deepEqual(factsOf('broken.mp4', ...broken), {});

  const length = Buffer.alloc(8); length.writeDoubleBE(12_500);
  const head = element('1a45dfa3', element('4282', Buffer.from('webm')));
  const info = element('1549a966', element('2ad7b1', Buffer.from([0x0f, 0x42, 0x40])), element('4489', length));
  const size = (...more: Buffer[]) => element('1654ae6b', element('ae', element('83', Buffer.from([2]))),
    element('ae', element('83', Buffer.from([1])), element('e0', element('b0', Buffer.from([1, 44])), element('ba', Buffer.from([200])), ...more)));
  const live = (...parts: Buffer[]) => Buffer.concat([Buffer.from('1853806701ffffffffffffff', 'hex'), ...parts]);
  assert.deepEqual(factsOf('a.webm', head, element('18538067', info, size())), facts);
  assert.deepEqual(factsOf('live.webm', head, live(element('1549a966'), size(), element('1f43b675', Buffer.alloc(1000)))), { pixels: [300, 200] });
  assert.deepEqual(factsOf('shown.webm', head, live(info, size(element('54b0', Buffer.from([2, 88]))))), { ...facts, pixels: [600, 200] });
  for (const broken of [[], [head], [head, live()], [head, live(element('1f43b675'), size())], [Buffer.alloc(1_000_000)]]) assert.deepEqual(factsOf('broken.webm', ...broken), {});
});
