import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { probeLocalConnection } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';

export function webAddress(input) {
  if (typeof input !== 'string' || !/^https?:\/\/[^/\\]/i.test(input.trim())) return null;
  const url = URL.parse(input.trim());
  if (!url?.hostname || url.username || url.password) return null;
  return url;
}

async function identity(endpoint, timeout, signal) {
  try {
    const request = endpoint.protocol === 'https:' ? getHttps : getHttp;
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const response = await new Promise((resolve, reject) => {
      // A direct, one-shot agent keeps local discovery independent of system proxies.
      request(endpoint, { agent: false, signal: requestSignal }, resolve)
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
    const result = await identity(new URL('/api/identity', url), 5000, signal);
    if (!result.issue) return { url };
    if (result.issue === 'notAlpacawork') issue = result.issue;
  }
  return { issue };
}

async function readInstalledWorkspace(env) {
  let installation;
  try {
    installation = await readFile(installationPath(env), 'utf8');
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'notInstalled' : 'stopped' };
  }
  try {
    const { workspace } = JSON.parse(installation);
    if (typeof workspace !== 'string' || !isAbsolute(workspace)) return { state: 'stopped' };
    return { workspace };
  } catch {
    return { state: 'stopped' };
  }
}

export async function isLocalInstalled(env = process.env) {
  return (await readInstalledWorkspace(env)).state !== 'notInstalled';
}

export async function discoverLocal(env = process.env) {
  const record = await readInstalledWorkspace(env);
  if (record.state) return record;
  const live = await probeLocalConnection(record.workspace, endpoint => identity(endpoint, 1500));
  if (live.status !== 'serving') return { state: 'stopped' };
  // Installation can select a different workspace while the published listener is being checked.
  const current = await readInstalledWorkspace(env);
  if (current.workspace !== record.workspace) return { state: 'stopped' };
  return { state: 'serving', url: new URL(live.localUrl) };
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
