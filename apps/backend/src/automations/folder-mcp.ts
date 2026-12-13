import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import { automationOperations } from '@alpacawork/contract/automation-program';
import { mcpProtocolVersions } from '@alpacawork/contract/mcp';
import { fileDigest } from '../control/file-journal.js';
import { envelope, errorResult, rpc, rpcError, rpcText } from '../receiver/mcp-rpc.js';
import { AlpacaworkError } from './bundle-ipc.js';
import { folderTools, type FolderOperation } from './bundle-folder.js';

export const folderMcpPath = '/api/automations/folder-mcp';
export const judgeFolderToolNames = folderTools.map(name => 'mcp__folder__' + name);
const descriptions = folderTools.map(name => {
  const operation = automationOperations[`folder.${name}`];
  return { name, description: operation.description, inputSchema: z.toJSONSchema(operation.input, { io: 'input' }),
    annotations: { readOnlyHint: !operation.write } };
});
const call = z.object({ name: z.enum(folderTools), arguments: z.unknown().optional() }).strict();
type Invoke = (name: FolderOperation, input: unknown, signal: AbortSignal, id: string) => Promise<unknown>;
type Grant = { signal: AbortSignal; expires: number; ready: boolean; invoke: Invoke | null;
  requests: Map<string, { fingerprint: string; response: Promise<unknown> }> };
export type FolderJudgeSession = {
  configPath: string;
  verified(): void;
  revoke(): void;
  close(): Promise<void>;
};

export class FolderMcp {
  private readonly grants = new Map<string, Grant>();

  open(server: string, expires: number, signal: AbortSignal, invoke: Invoke | null): FolderJudgeSession {
    const token = randomBytes(32);
    const key = fileDigest(token);
    const directory = mkdtempSync(join(tmpdir(), 'automation-folder-mcp-'));
    const configPath = join(directory, 'mcp.json');
    try {
      writeFileSync(configPath, JSON.stringify({ mcpServers: {
        folder: { type: 'http', url: new URL(folderMcpPath, server).href, headers: { Authorization: 'Bearer ' + token.toString('hex') } },
      } }), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    const closing = new AbortController();
    const grant: Grant = { signal: AbortSignal.any([signal, closing.signal]), expires, ready: false, invoke, requests: new Map() };
    this.grants.set(key, grant);
    const revoke = () => { this.grants.delete(key); closing.abort(); };
    return {
      configPath,
      revoke,
      verified: () => { grant.ready = true; },
      close: async () => {
        revoke();
        await Promise.allSettled([...grant.requests.values()].map(request => request.response));
        rmSync(directory, { recursive: true, force: true });
      },
    };
  }

  install(api: Hono, readJson: (request: Request) => Promise<unknown>) {
    api.all(folderMcpPath, async c => {
      const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('Authorization') ?? '')?.[1];
      const grant = token ? this.grants.get(fileDigest(Buffer.from(token, 'hex'))) : undefined;
      const active = () => grant && !grant.signal.aborted && Date.now() < grant.expires;
      if (!grant || !active()) return rpcError(null, -32000, 'Automation folder credential is inactive', 403);
      if (c.req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      const version = c.req.header('MCP-Protocol-Version');
      if (version && !mcpProtocolVersions.some(known => known === version))
        return rpcError(null, -32600, 'Unsupported MCP protocol version', 400);
      let raw: unknown;
      try { raw = await readJson(c.req.raw); }
      catch { return rpcError(null, -32700, 'Invalid JSON-RPC request', 400); }
      const message = envelope.safeParse(raw);
      if (!message.success) return rpcError(null, -32600, 'Invalid JSON-RPC request', 400);
      const { id, method, params } = message.data;
      if (id === undefined) return new Response(null, { status: 202 });
      if (!active()) return rpcError(id, -32000, 'Automation folder credential is inactive', 403);
      if (method === 'initialize') {
        const requested = z.object({ protocolVersion: z.string() }).safeParse(params);
        if (!requested.success) return rpcError(id, -32602, 'protocolVersion is required');
        return rpc(id, { protocolVersion: mcpProtocolVersions.find(each => each === requested.data.protocolVersion) ?? mcpProtocolVersions[0],
          capabilities: { tools: {} }, serverInfo: { name: 'folder', version: '1' } });
      }
      if (method === 'ping') return rpc(id, {});
      if (method === 'tools/list') return rpc(id, { tools: descriptions });
      if (method !== 'tools/call') return rpcError(id, -32601, 'Unknown method');
      if (!grant.ready || !grant.invoke)
        return rpc(id, errorResult({ code: 'forbidden', message: 'The automation folder is not available' }));
      const parsed = call.safeParse(params);
      if (!parsed.success) return rpcError(id, -32602, 'Use an automation folder tool');
      const requestId = JSON.stringify(id);
      const fingerprint = fileDigest(Buffer.from(JSON.stringify(parsed.data)));
      const repeated = grant.requests.get(requestId);
      if (repeated) return fingerprint === repeated.fingerprint ? rpc(id, await repeated.response)
        : rpc(id, errorResult({ code: 'conflict', message: 'Operation ID belongs to a different input' }));
      if (grant.requests.size >= 12)
        return rpc(id, errorResult({ code: 'limit', message: 'The AI reached its 12 folder tool calls' }));
      const invoke = grant.invoke;
      const response = Promise.resolve().then(async () => {
        try {
          const value = await invoke(`folder.${parsed.data.name}`, parsed.data.arguments, grant.signal, requestId);
          return { content: [rpcText(value)] };
        } catch (error) {
          return errorResult(error instanceof AlpacaworkError ? { code: error.code, message: error.message }
            : { code: 'temporary', message: 'The folder operation could not finish' });
        }
      });
      grant.requests.set(requestId, { fingerprint, response });
      return rpc(id, await response);
    });
  }
}
