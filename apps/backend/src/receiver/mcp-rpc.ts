import { z } from 'zod';
import { jsonHeaders } from './request-scope.js';

// MCP metadata belongs to the request envelope. Keep method parameters for their own validation.
const requestParams = z.looseObject({ _meta: z.record(z.string(), z.unknown()).optional() })
  .transform(({ _meta, ...params }) => params);
export const envelope = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string(), params: requestParams.optional() });
export function rpc(id: string | number | null, result: unknown): Response {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: jsonHeaders });
}
export function rpcError(id: string | number | null, code: number, message: string, status = 200): Response {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status, headers: jsonHeaders });
}
export function rpcText(value: unknown) { return { type: 'text' as const, text: JSON.stringify(value) }; }
export const errorResult = (value: unknown) => ({ isError: true, content: [rpcText(value)] });
