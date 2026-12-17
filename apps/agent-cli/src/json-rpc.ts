import { startProvider, stopProvider } from './provider-process.js';
import { LIMITS_CALL_MS } from '@alpacawork/contract/agent-limits';

/** What a caller uses once the child has answered `initialize`. */
export type RpcPeer = {
  /** Ask the child one question; an error answer rejects. */
  request(method: string, params: unknown): Promise<unknown>;
  /** Tell the child something without expecting an answer. */
  notify(method: string, params: unknown): void;
};
type Message = { id?: number | string; result?: unknown; error?: { message?: string } };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/**
 * One model-free read over a line-delimited JSON-RPC child, bounded by `LIMITS_CALL_MS`: this owner starts the process,
 * reads unordered answers, fails on a process error, an early exit or the deadline, and always stops the child. Callers
 * own what to ask after `initialize` and how to read the answers.
 */
export async function readJsonRpc<Value>(options: { command: string; args: readonly string[]; initialize: unknown;
  /** Grok's dialect marks every message with `"jsonrpc": "2.0"`; Codex's app-server does not. */
  jsonrpc?: boolean; exchange: (peer: RpcPeer, initialized: unknown) => Promise<Value> }): Promise<Value> {
  const child = startProvider(options.command, [...options.args], { stdio: ['pipe', 'pipe', 'ignore'] });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Value>((resolve, reject) => {
      const waiting = new Map<number, Pending>();
      let nextId = 1, buffered = '', settled = false;
      const fail = (error: Error) => { if (!settled) { settled = true; reject(error); } };
      const finish = (value: Value) => { if (!settled) { settled = true; resolve(value); } };
      const write = (message: object) => {
        if (settled) return;
        child.stdin.write(`${JSON.stringify(options.jsonrpc ? { jsonrpc: '2.0', ...message } : message)}\n`);
      };
      const peer: RpcPeer = {
        request(method, params) {
          const id = nextId++;
          return new Promise((answer, refuse) => {
            waiting.set(id, { resolve: answer, reject: refuse });
            write({ id, method, params });
          });
        },
        notify(method, params) { write({ method, params }); },
      };
      timer = setTimeout(() => fail(new Error('the agent did not answer in time')), LIMITS_CALL_MS);
      child.once('error', fail);
      child.stdin.once('error', fail);
      child.once('exit', code => fail(new Error(`the agent ended (${code})`)));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffered += chunk;
        for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
          let message: Message;
          try { message = JSON.parse(buffered.slice(0, end)); } catch { message = {}; }
          buffered = buffered.slice(end + 1);
          if (typeof message.id !== 'number') continue;
          const pending = waiting.get(message.id);
          if (!pending) continue;
          waiting.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message ?? 'the agent returned an error'));
          else pending.resolve(message.result);
        }
      });
      const id = nextId++;
      waiting.set(id, { resolve: initialized => {
        options.exchange(peer, initialized).then(finish, fail);
      }, reject: fail });
      write({ id, method: 'initialize', params: options.initialize });
    });
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    stopProvider(child);
  }
}
