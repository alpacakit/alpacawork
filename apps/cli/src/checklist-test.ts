import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { constants } from 'node:os';

function git(args: readonly string[]): string | null {
  const result = spawnSync('git', args, { encoding: 'utf8', timeout: 5_000 });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** Run the exact argv in the caller's directory. Keep stdout available for the CLI's JSON result. */
export async function runChecklistTest(argv: [string, ...string[]]) {
  const id = randomUUID();
  const commit = git(['rev-parse', '--verify', 'HEAD']);
  const status = commit === null ? null : git(['status', '--porcelain']);
  const startedAt = new Date().toISOString();
  let outputChars = 0;
  const exitCode = await new Promise<number>(resolve => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
    const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
    for (const [index, stream] of [child.stdout, child.stderr].entries()) {
      const decoder = decoders[index]!;
      stream.on('data', (chunk: Buffer) => {
        const decoded = decoder.write(chunk);
        outputChars += [...decoded].length;
        process.stderr.write(decoded);
      });
      stream.on('end', () => {
        const tail = decoder.end();
        outputChars += [...tail].length;
        process.stderr.write(tail);
      });
    }
    child.once('error', (error: NodeJS.ErrnoException) => {
      process.stderr.write(error.message + '\n');
      resolve(error.code === 'ENOENT' ? 127 : 126);
    });
    child.once('close', (code, signal) => resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)));
  });
  return { exitCode, trial: { id, argv, startedAt, endedAt: new Date().toISOString(),
    commit, dirty: status === null ? null : status !== '', outputChars } };
}
