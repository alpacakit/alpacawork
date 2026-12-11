import fs from 'node:fs';
import path from 'node:path';

// Standalone mini probe for Item 7B under Developer Mode OFF
const [workDir] = process.argv.slice(2);
const base = path.join(workDir, `item7-devmode-off-${Date.now()}`);
const dirA = path.join(base, 'dirA');
fs.mkdirSync(dirA, { recursive: true });
fs.writeFileSync(path.join(dirA, 'marker.txt'), 'FROM_A');

const out = {};
for (const [label, target, linkName, type] of [
  ['junction', dirA, 'junc', 'junction'],
  ['dir', dirA, 'dirlink', 'dir'],
  ['file', path.join(dirA, 'marker.txt'), 'filelink', 'file'],
]) {
  try {
    fs.symlinkSync(target, path.join(base, linkName), type);
    out[label] = { ok: true };
  } catch (err) {
    out[label] = { ok: false, code: err.code, errno: err.errno, syscall: err.syscall, message: err.message };
  }
}
console.log('ITEM7_DEVMODE_OFF_RESULT:', JSON.stringify(out, null, 2));
