import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';

export { installationPath };

export function createConnectionChanges() {
  let active = false;

  async function apply(fallback, change) {
    if (active) return fallback;
    active = true;
    try {
      return await change();
    } finally {
      active = false;
    }
  }

  async function probe(fallback, isCurrent, check, accept) {
    if (active || !isCurrent()) return fallback;
    const result = await check();
    // A slow probe must leave people free to choose a different connection.
    return apply(fallback, () => isCurrent() ? accept(result) : fallback);
  }

  return { apply, probe, get active() { return active; } };
}

export function webAddress(input) {
  if (typeof input !== 'string' || !/^https?:\/\/[^/\\]/i.test(input.trim())) return null;
  const url = URL.parse(input.trim());
  if (!url?.hostname || url.username || url.password) return null;
  return url;
}

async function identity(url, timeout, signal) {
  try {
    const request = url.protocol === 'https:' ? getHttps : getHttp;
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const response = await new Promise((resolve, reject) => {
      // A direct, one-shot agent keeps local discovery independent of system proxies.
      request(new URL('/api/identity', url), { agent: false, signal: requestSignal }, resolve)
        .once('error', reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      return { issue: 'notAlpacawork' };
    }
    let length = 0;
    const chunks = [];
    for await (const chunk of response) {
      length += chunk.length;
      if (length > 16_384) {
        response.destroy();
        return { issue: 'notAlpacawork' };
      }
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks));
      return typeof value?.generation === 'string' && value.generation && typeof value.root === 'string'
        ? { generation: value.generation, root: value.root }
        : { issue: 'notAlpacawork' };
    } catch {
      return { issue: 'notAlpacawork' };
    }
  } catch {
    return { issue: 'unreachable' };
  }
}

export async function verifyAddress(input, signal) {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096) return { issue: 'invalid' };
  const address = input.trim();
  const candidates = /^[^/?#]+:\/\//.test(address)
    ? [address]
    : ['https://', 'http://'].map(scheme => scheme + address);
  let issue = 'unreachable';
  for (const candidate of candidates) {
    if (signal?.aborted) return { issue: 'unreachable' };
    const url = webAddress(candidate);
    if (!url) return { issue: 'invalid' };
    const result = await identity(url, 5000, signal);
    if (!result.issue) return { url };
    if (result.issue === 'notAlpacawork') issue = result.issue;
  }
  return { issue };
}

async function readLocalRecord(env) {
  let installation;
  try {
    installation = await readFile(installationPath(env), 'utf8');
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'notInstalled' : 'stopped' };
  }
  try {
    const { workspace } = JSON.parse(installation);
    if (typeof workspace !== 'string' || !isAbsolute(workspace)) return { state: 'stopped' };
    const { url, generation } = readConnection(connectionPath(workspace));
    return { workspace, url, generation };
  } catch {
    return { state: 'stopped' };
  }
}

export async function discoverLocal(env = process.env) {
  const record = await readLocalRecord(env);
  if (record.state) return record;
  const live = await identity(record.url, 1500);
  if (live.generation !== record.generation || live.root !== record.workspace) {
    return { state: 'stopped' };
  }
  // The listener can republish its address while the identity request is in flight.
  const current = await readLocalRecord(env);
  if (current.workspace !== record.workspace || current.url?.href !== record.url.href ||
      current.generation !== record.generation) {
    return { state: 'stopped' };
  }
  return { state: 'serving', ...record };
}

export async function readPreference(file) {
  try {
    const parsed = webAddress(await readFile(file, 'utf8'));
    if (!parsed) throw new Error('Invalid saved server address');
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function savePreference(file, url) {
  if (!url) {
    await rm(file, { force: true });
    return;
  }
  const pending = file + '.' + randomUUID();
  try {
    await writeFile(pending, url.href + '\n', { mode: 0o600, flag: 'wx' });
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
}
