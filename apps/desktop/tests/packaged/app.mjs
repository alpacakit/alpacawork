// Run a built app and drive its pages through the DevTools protocol.
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export async function until(what, read, timeout = 30_000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(200)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function startApp(executable, args, env) {
  const child = spawn(executable, [...args, '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    { env, stdio: ['ignore', 'inherit', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; process.stderr.write(data); });
  async function stop() {
    if (child.exitCode === null && child.kill()) await exited;
  }
  try {
    const port = await until('the debugging port', () => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(stderr)?.[1]);
    const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
      .filter(({ type }) => type === 'page');
    /** The page whose URL matches, once it is open. */
    const page = async (pattern, timeout) => connect(await until(`a page at ${pattern}`,
      async () => (await pages().catch(() => [])).find(({ url }) => pattern.test(url)), timeout));
    return { child, exited, stop, pages, page, stderr: () => stderr };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function connect({ webSocketDebuggerUrl }) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const calls = new Map();
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(data);
    calls.get(id)?.resolve(result);
    calls.delete(id);
  };
  socket.onclose = () => { for (const call of calls.values()) call.reject(new Error('The page closed')); };
  let id = 0;
  function send(method, params) {
    const call = Promise.withResolvers();
    calls.set(++id, call);
    socket.send(JSON.stringify({ id, method, params }));
    return call.promise;
  }
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  return {
    evaluate,
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot')).data, 'base64'),
    shown: (selector, timeout) => until(`${selector} to be shown`,
      () => evaluate(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility() ?? false`), timeout),
    click: selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`),
    close: () => socket.close(),
  };
}
