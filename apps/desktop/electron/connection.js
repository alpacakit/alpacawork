import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';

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

async function identity(url, timeout) {
  try {
    const request = url.protocol === 'https:' ? getHttps : getHttp;
    const response = await new Promise((resolve, reject) => {
      // A direct, one-shot agent keeps local discovery independent of system proxies.
      request(new URL('/api/identity', url), { agent: false, signal: AbortSignal.timeout(timeout) }, resolve)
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
      if (length > 16_384) return { issue: 'notAlpacawork' };
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks));
      return typeof value?.generation === 'string' && value.generation
        ? { generation: value.generation, root: value.root }
        : { issue: 'notAlpacawork' };
    } catch {
      return { issue: 'notAlpacawork' };
    }
  } catch {
    return { issue: 'unreachable' };
  }
}

export async function verifyAddress(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096) return { issue: 'invalid' };
  const address = input.trim();
  const candidates = /^[^/?#]+:\/\//.test(address)
    ? [address]
    : ['https://', 'http://'].map(scheme => scheme + address);
  let issue = 'unreachable';
  for (const candidate of candidates) {
    const url = webAddress(candidate);
    if (!url) return { issue: 'invalid' };
    const result = await identity(url, 5000);
    if (!result.issue) return { url };
    if (result.issue === 'notAlpacawork') issue = result.issue;
  }
  return { issue };
}

async function readLocalRecord() {
  if (process.platform === 'win32') return { state: 'notInstalled' };
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  let installation;
  try {
    installation = await readFile(join(config, 'alpacawork', 'installation.json'), 'utf8');
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'notInstalled' : 'stopped' };
  }
  try {
    const { workspace } = JSON.parse(installation);
    if (typeof workspace !== 'string' || !isAbsolute(workspace)) return { state: 'stopped' };
    const { url: address, generation } = JSON.parse(
      await readFile(join(workspace, '.alpacawork', 'connection.json'), 'utf8'),
    );
    const url = webAddress(address);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
        url.href !== url.origin + '/' || typeof generation !== 'string' || !uuid.test(generation)) {
      return { state: 'stopped' };
    }
    return { workspace, url, generation };
  } catch {
    return { state: 'stopped' };
  }
}

export async function discoverLocal() {
  const record = await readLocalRecord();
  if (record.state) return record;
  const live = await identity(record.url, 1500);
  if (live.generation !== record.generation || live.root !== record.workspace) {
    return { state: 'stopped' };
  }
  // The listener can republish its address while the identity request is in flight.
  const current = await readLocalRecord();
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
