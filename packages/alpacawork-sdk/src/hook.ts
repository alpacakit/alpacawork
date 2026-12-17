import type { AutomationSignalResult, Json } from './contract.generated.ts';
import { automationHookKeyMax, automationResponseShapes, automationSignalDepth } from './contract.generated.ts';
import { AlpacaworkError } from './errors.ts';
import { budgetForOperation, toJsonText, validateHookUrl, writeHook, type TransportOptions } from './transport.ts';
import type { RequestOptions } from './client.ts';

/** Input for {@link sendHook}. */
export interface SendHookInput {
  /** The hook URL issued for one automation: `<origin>/hooks/<token>`. Any other path is refused before sending. */
  url: string | URL;
  /**
   * Retry key for this occurrence, sent as `Idempotency-Key` (1 to 512 printable ASCII characters, no surrounding
   * spaces). Use a value you can make again when you resend, such as a CI run ID. While its receipt record remains,
   * the same key with the same data is received once; the same key with other data is refused
   * (`conflict`). After a restore or after the record expires, read the run history before sending again.
   */
  key: string;
  /** JSON data for the automation (up to 64 KiB and the contract nesting limit for signal data). It arrives as `event.items[].data`. */
  data: Json;
}

/** Options for {@link sendHook}. */
export interface SendHookOptions extends RequestOptions {
  fetch?: typeof globalThis.fetch | undefined;
}

/** What a hook delivery returned. */
export type SendHookResult =
  /**
   * The automation is enabled and received the signal. `result.duplicate` is true when the same key and data were
   * already received while their receipt record remains.
   */
  | { automationEnabled: true; result: AutomationSignalResult }
  /** The automation is disabled; nothing was received (HTTP 204). */
  | { automationEnabled: false; result: null };

const DEFAULT_HOOK_TIMEOUT_MS = 65_000;

/**
 * Posts JSON data to an automation's hook URL. The URL can only signal that one automation and needs no
 * credential, so it is convenient for CI or another service. It does not restrict network access to the
 * server: anyone who can reach the URL can signal that automation.
 */
export async function sendHook(input: SendHookInput, options: SendHookOptions = {}): Promise<SendHookResult> {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('sendHook input must be an object.');
  }
  const url = validateHookUrl(input.url);
  if (typeof input.key !== 'string' || input.key.length < 1 || input.key.length > automationHookKeyMax ||
      input.key !== input.key.trim() || /[^\x20-\x7E]/.test(input.key)) {
    throw new AlpacaworkError('invalid', 'sendHook',
      'key must be 1 to 512 printable ASCII characters with no surrounding spaces.');
  }
  const body = toJsonText(input.data, 'sendHook', 'data', automationSignalDepth);
  const base: TransportOptions = {
    server: url.origin,
    fetch: globalThis.fetch,
    timeoutMs: DEFAULT_HOOK_TIMEOUT_MS,
  };
  const call = budgetForOperation(base, 'sendHook', options);
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw new AlpacaworkError('invalid', 'sendHook', 'fetch must be a function.');
  }
  base.fetch = options.fetch ?? globalThis.fetch;
  return writeHook(base, url, input.key, body, call, automationResponseShapes.signal);
}
