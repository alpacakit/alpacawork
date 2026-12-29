import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pictureSize } from '@alpacawork/backend/test-dist/control/picture-size.js';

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

/** A JPEG's own headers: a profile longer than one read, EXIF with the orientation given, then the frame of 300 by 200. */
function jpeg(orientation: number, little = false): Buffer {
  const segment = (marker: number, body: Buffer) => {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(body.length + 2);
    return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
  };
  const tiff = Buffer.alloc(26);
  tiff.write(little ? 'II' : 'MM', 'latin1');
  const put = (at: number, value: number, bytes: number) => little ? tiff.writeUIntLE(value, at, bytes) : tiff.writeUIntBE(value, at, bytes);
  put(2, 42, 2); put(4, 8, 4); put(8, 1, 2); put(10, 0x0112, 2); put(12, 3, 2); put(14, 1, 4); put(18, orientation, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe2, Buffer.alloc(60_000)),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])), Buffer.from([0xff]),
    segment(0xc4, Buffer.alloc(20)), segment(0xc2, Buffer.from([8, 0, 200, 300 >> 8, 300 & 255, 3]))]);
}

function fixture(t: { after(callback: () => void): void }) {
  const folder = mkdtempSync(join(tmpdir(), 'picture-size-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return (name: string, bytes: Uint8Array) => { writeFileSync(join(folder, name), bytes); return pictureSize(join(folder, name)); };
}

test('a picture\'s size is read from the header of each format', t => {
  const sizeOf = fixture(t);
  for (const [name, head] of heads) assert.deepEqual(sizeOf(name, Buffer.from(head, 'base64')), [300, 200], name);
  assert.deepEqual(sizeOf('upright.jpg', jpeg(1)), [300, 200]);
  for (const little of [false, true]) assert.deepEqual(sizeOf('on-its-side.jpeg', jpeg(6, little)), [200, 300], 'as browsers draw it');
});

test('a file cut short, of another format or gone has no size, and does not fail', t => {
  const sizeOf = fixture(t), whole = jpeg(1);
  for (const [name, head] of heads) assert.equal(sizeOf(name, Buffer.from(head, 'base64').subarray(0, 8)), undefined, name);
  for (const length of [0, 1, 2, 5, 60_010, whole.length - 3]) assert.equal(sizeOf('cut.jpg', whole.subarray(0, length)), undefined, String(length));
  assert.equal(sizeOf('really-a-gif.png', Buffer.from(heads[2][1], 'base64')), undefined);
  assert.equal(sizeOf('notes.md', Buffer.from('# Notes')), undefined);
  assert.equal(pictureSize(join(tmpdir(), 'picture-size-absent', 'a.png')), undefined);
});
