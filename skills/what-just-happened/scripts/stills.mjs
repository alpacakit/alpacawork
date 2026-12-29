// Saves stills of the user's screen recording into a folder here, and leaves none on their Mac.
// node stills.mjs <folder> [--here] --from <time> --to <time> [other options of `backclip clip frames`]
// --here: this PC is that Mac. Otherwise it is `user-screen` in ~/.ssh/config (references/setup.md).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const [target, ...rest] = process.argv.slice(2);
const here = rest.includes('--here'), options = rest.filter(option => option !== '--here');
const unsafe = options.find(option => !/^[\w:.+-]+$/.test(option));
if (!target || target.startsWith('-') || unsafe) { console.error(unsafe ? `Not an option or a value: ${unsafe}` : 'The folder to save into comes first'); process.exit(2); }
const folder = resolve(target);
mkdirSync(folder, { recursive: true, mode: 0o700 });

const run = (file, args, input) => {
  const { status, stdout, error } = spawnSync(file, args, { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'] });
  if (error) console.error(`${file}: ${error.message}`);
  return { status: status ?? 1, stdout: stdout ?? Buffer.alloc(0) };
};
const take = `backclip clip frames ${options.join(' ')} --out-dir`;
// The Mac deletes its own copy, so nothing stays there when this side is stopped midway: its shell runs on to the end.
// The answer goes first, on a line of its own, then the stills as a tar. fd 3 keeps out what the login shell prints.
const onMac = `d=$(mktemp -d /tmp/what-just-happened.XXXXXX) || exit 1
trap "rm -rf $d" EXIT
trap "exit 1" HUP INT TERM PIPE
a=$(${take} $d </dev/null); s=$?
print -r -- "\${a//$'\\n'/ }" >&3
tar --no-xattrs --no-mac-metadata -cf - -C $d . >&3
exit $s`;
// A login shell: a plain command has no Homebrew folder on PATH.
const { status: taken, stdout } = here ? run('zsh', ['-lc', `${take} "$1"`, 'zsh', folder])
  : run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'user-screen', 'zsh -l /dev/fd/0 3>&1 >&2'], onMac);
let status = taken;
const end = here ? stdout.length : stdout.indexOf('\n');
const text = stdout.subarray(0, Math.max(end, 0)).toString().trim();
let answer;
try { answer = JSON.parse(text); } catch { /* shown as it is */ }
const frames = (answer?.frames ?? []).map(frame => ({ ...frame, path: join(folder, basename(frame.path)) }));
const copied = here || !frames.length || run('tar', ['-xf', '-', '-C', folder], stdout.subarray(end + 1)).status === 0;
if (!frames.length) console.log(answer ? JSON.stringify(answer) : text);
else if (!copied || frames.some(frame => !existsSync(frame.path))) {
  status = 1;
  console.error('The stills could not be copied here. Take them again while the recording is kept.');
} else {
  const { frames: _, ...about } = answer;
  writeFileSync(join(folder, 'frames.json'), JSON.stringify({ frames, ...about }, null, 1));
  console.log(JSON.stringify({ saved: frames.length, folder, first: frames[0].at.iso, last: frames.at(-1).at.iso, ...about }));
}
process.exit(status);
