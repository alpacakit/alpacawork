// Saves stills of the user's screen recording into a folder here, and leaves none on their Mac.
// node stills.mjs <folder> [--here] --from <time> --to <time> [other options of `backclip clip frames`]
// --here: this PC is that Mac. Otherwise it is `user-screen` in ~/.ssh/config (references/setup.md).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const [target, ...rest] = process.argv.slice(2);
const here = rest.includes('--here'), options = rest.filter(option => option !== '--here');
const unsafe = options.find(option => !/^[\w:.+-]+$/.test(option));
if (!target || target.startsWith('-') || unsafe) { console.error(unsafe ? `Not an option or a value: ${unsafe}` : 'The folder to save into comes first'); process.exit(2); }
const folder = resolve(target);
mkdirSync(folder, { recursive: true, mode: 0o700 });

const quiet = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5'];
const run = (file, args) => {
  const { status, stdout, error } = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] });
  if (error) console.error(`${file}: ${error.message}`);
  return { status: status ?? 1, stdout: stdout ?? '' };
};
// A login shell: a plain ssh command has no Homebrew folder on PATH.
const mac = command => here ? run('zsh', ['-lc', command]) : run('ssh', [...quiet, 'user-screen', `zsh -lc '${command}'`]);

let source = folder;
if (!here) {
  const made = mac('mktemp -d /tmp/what-just-happened.XXXXXX');
  if (made.status !== 0) process.exit(made.status);
  source = made.stdout.trim().split('\n').at(-1);
  if (!/^\/tmp\/what-just-happened\.\w+$/.test(source)) { console.error(`Unexpected answer: ${made.stdout}`); process.exit(1); }
}
let status = 1;
try {
  const taken = mac(`backclip clip frames ${options.join(' ')} --out-dir "${source}"`);
  status = taken.status;
  let answer;
  try { answer = JSON.parse(taken.stdout); } catch { /* shown as it is */ }
  const copied = here || !answer?.frames?.length ? 0 : run('scp', ['-q', ...quiet, `user-screen:${source}/*`, folder]).status;
  if (copied !== 0) {
    status = copied;
    console.error('The stills could not be copied here. Take them again while the recording is kept.');
  } else if (answer?.frames?.length) {
    answer.frames = answer.frames.map(frame => ({ ...frame, path: join(folder, basename(frame.path)) }));
    writeFileSync(join(folder, 'frames.json'), JSON.stringify(answer, null, 1));
    const { frames, ...about } = answer;
    console.log(JSON.stringify({ saved: frames.length, folder, first: frames[0].at.iso, last: frames.at(-1).at.iso, ...about }));
  } else console.log(taken.stdout.trim());
} finally {
  if (!here && mac(`rm -r ${source}`).status !== 0) { console.error(`Stills are left on the Mac: ${source}`); status ||= 1; }
}
process.exit(status);
