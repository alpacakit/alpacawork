import type { AutomationSignalResult, Json } from './contract.generated.ts';
import { automationHookKeyMax } from './contract.generated.ts';
import { budget, validateHookUrl, writeHook, type TransportOptions } from './transport.ts';
import type { RequestOptions } from './client.ts';

/** Input for {@link sendHook}. */
export interface SendHookInput {
  /** The hook URL issued for one automation: `<origin>/hooks/<token>`. Any other path is refused before sending. */
  url: string | URL;
  /**
   * Retry key for this occurrence, sent as `Idempotency-Key` (1 to 512 characters, no surrounding spaces).
   * Use a value you can make again when you resend, such as a CI run ID. The same key with the same data
   * is received only once; the same key with other data is refused (`idempotency_conflict`).
   */
  key: string;
  /** JSON data for the automation (up to 64 KiB, depth 8). It arrives as `event.items[].data`. */
  data: Json;
}

/** Options for {@link sendHook}. */
export interface SendHookOptions extends RequestOptions {
  fetch?: typeof globalThis.fetch;
}

/** What a hook delivery returned. */
export type SendHookResult =
  /** The automation is enabled and received the signal (`result.duplicate` is true for a resent key). */
  | { automationEnabled: true; result: AutomationSignalResult }
  /** The automation is disabled; nothing was received (HTTP 204). */
  | { automationEnabled: false; result: null };

/**
 * Posts JSON data to an automation's hook URL. The URL can only signal that one automation,
 * so it is the way to call alpacawork from CI or another service without giving it full access.
 */
export async function sendHook(input: SendHookInput, options: SendHookOptions = {}): Promise<SendHookResult> {
  const url = validateHookUrl(input.url);
  if (typeof input.key !== 'string' || input.key.length < 1 || input.key.length > automationHookKeyMax ||
      input.key !== input.key.trim() || /[\r\n]/.test(input.key)) {
    throw new TypeError('key must be 1 to 512 characters with no surrounding spaces.');
  }
  let body: string | undefined;
  try { body = JSON.stringify(input.data); }
  catch (error) { throw new TypeError('data must be JSON-serializable.', { cause: error }); }
  if (body === undefined) throw new TypeError('data must be a JSON value.');
  const base: TransportOptions = {
    server: url.origin,
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: options.timeoutMs ?? 65_000,
  };
  return writeHook(base, url, input.key, body, budget(base, options));
}
