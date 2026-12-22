// Synthetic Claude command with a console child and a detached grandchild.
import { spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Like the real command, answers control requests (the server's model and limit queries) and starts work only on
// a user message. Resolves false when stdin closes without one.
function userMessage() {
  const input = createInterface({ input: process.stdin });
  return new Promise(resolve => {
    input.on('line', line => {
      const { type, request_id } = JSON.parse(line);
      if (type === 'user') resolve(true);
      else if (type === 'control_request')
        console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: {} } }));
    });
    input.once('close', () => resolve(false));
  });
}

const [command, path] = process.argv.slice(2);
if (command === 'grandchild') {
  writeFileSync(path, String(process.pid));
  setTimeout(() => process.exit(125), 150_000);
} else if (command === 'child') {
  const child = spawn(process.execPath, [import.meta.filename, 'grandchild', path], { detached: true, stdio: 'ignore' });
  child.unref();
  setTimeout(() => process.exit(125), 150_000);
} else {
  const args = process.argv.slice(3);
  if (args.includes('--version')) console.log('2.1.100 (Claude Code)');
  else if (args.includes('status')) console.log(JSON.stringify({ loggedIn: true }));
  else if (await userMessage()) {
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: '819e2dec-c722-43b8-ac5f-88cf840551a1' }));
    const marker = command + '.grandchild';
    const child = spawn(process.execPath, [import.meta.filename, 'child', marker], { stdio: 'ignore' });
    let grandchild;
    for (let i = 0; i < 200 && !grandchild; i++) {
      try { grandchild = Number(readFileSync(marker, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!grandchild) await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!grandchild) throw new Error('No grandchild receipt');
    writeFileSync(command + '.tmp', JSON.stringify({ pids: [process.pid, child.pid, grandchild], path: process.env.PATH }));
    renameSync(command + '.tmp', command);
    setTimeout(() => process.exit(125), 150_000);
  }
}
