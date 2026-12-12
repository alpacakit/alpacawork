import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import { MAX_FILE_BYTES, deliverablePartPath, exportManifest } from '@alpacawork/contract';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { hasCode, parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { boundedFile, tooLarge } from './byte-upload.js';
import { requestBytes } from './transport.js';

const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message);
const slash = (path: string) => normalize(path).split(sep).join('/');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function reference(kind: 'commit' | 'url' | 'pr', value: string) {
  const split = value.lastIndexOf('=');
  // Preserve query strings, whose equals signs are part of the URL.
  const labeled = split > 0 && !/[?#]/.test(value.slice(0, split));
  const ref = labeled ? value.slice(0, split) : value;
  const label = labeled ? value.slice(split + 1) : undefined;
  try {
    if (kind === 'commit') {
      if (!/^[a-f0-9]{4,64}$/i.test(ref)) throw invalid('Expected a commit SHA');
      const repo = git('remote', 'get-url', 'origin');
      return { kind, role: 'whole', label: label ?? kind, repo: repo.replace(/^(https?:\/\/)[^/]*@/i, '$1'),
        ref: git('rev-parse', '--verify', ref + '^{commit}') };
    }
    return { kind, role: 'whole', ref, label: label ?? (kind === 'url' ? new URL(ref).hostname : kind) };
  } catch { throw invalid('Cannot resolve --' + kind + ' reference'); }
}

function annotation(value: string, evidence: boolean) {
  const match = evidence
    ? /^([^@>]+)(?:@(D\d+@\d+)#([^:]+):(\d+,\d+,\d+,\d+))?(?:>(D\d+))?$/.exec(value)
    : /^([^@>]+)(?:@()([^:]+):(\d+,\d+,\d+,\d+))?$/.exec(value);
  if (!match) throw invalid('Expected a label with optional crop coordinates');
  const [, label, version, whole, area, target] = match;
  return { label, ...(target && { target }), ...(area && { source: {
    label: whole, area: area.split(',').map(Number), ...(version && { version }),
  } }) };
}

/** Expand local paths before the shared command schema validates the JSON metadata. */
export async function prepareParts(command: string, options: Record<string, unknown>, input: Record<string, unknown>) {
  const files: Uint8Array[] = [];
  const add = command === 'deliverable/add';
  if (!add && command !== 'task/checklist/ok' && command !== 'task/checklist/ng') return files;
  const parts: ({ label?: string; path?: string } & Record<string, unknown>)[] = [];
  let remaining = MAX_FILE_BYTES;
  const values = (key: string) => (options[key] ?? []) as string[];
  async function visit(local: string, path: string, kind: string, suffix?: string) {
    const stat = await lstat(local);
    if (stat.isDirectory() && kind === 'file' && suffix === undefined) {
      for (const name of (await readdir(local)).sort()) await visit(join(local, name), path ? path + '/' + name : name, kind);
      return;
    }
    if (!stat.isFile()) throw invalid('Expected a regular file or an unlabeled --file directory');
    if (stat.size > remaining) throw tooLarge('Combined upload', MAX_FILE_BYTES);
    const bytes = await boundedFile(local, remaining, local);
    remaining -= bytes.length;
    files.push(bytes);
    if (kind === 'file') parts.push({ kind: 'file', role: 'whole', path, label: suffix });
    else {
      const detail = annotation(suffix ?? '', !add);
      parts.push({ path, ...detail, ...(add && { kind: 'file', role: 'change' }) });
    }
  }
  for (const kind of add ? ['file', 'changeFile'] : ['evidence']) {
    for (const value of values(kind)) {
      let split = value.lastIndexOf('=');
      if (kind === 'file' && split >= 0) {
        // A literal filename may contain the same separator as an explicit label.
        try { await lstat(value); split = -1; }
        catch (error) { if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error; }
      }
      const local = split < 0 ? value : value.slice(0, split);
      const path = slash(local);
      try {
        const directory = kind === 'file' && (await lstat(local)).isDirectory();
        await visit(local, directory ? '' : validTaskFileName(path) ? path : basename(local), kind,
          split < 0 ? undefined : value.slice(split + 1));
      } catch (error) {
        if (error instanceof Problem) throw error;
        throw invalid('Cannot read ' + local);
      }
    }
  }
  if (add) for (const kind of ['commit', 'pr', 'url'] as const)
    for (const value of values(kind)) parts.push(reference(kind, value));
  const labels = new Set(parts.map(part => part.label));
  for (const part of parts) {
    if (part.label !== undefined) continue;
    const base = part.path!.replace(/[\/\s()<>\[\]#@=:,]/gu, '-');
    let label = base, number = 2;
    while (labels.has(label)) label = base + '-' + number++;
    part.label = label;
    labels.add(label);
  }
  if (parts.length) input[add ? 'parts' : 'evidence'] = parts;
  return files;
}

/** Restore pins compare the complete request across CLI invocations, including its MIME boundary. */
export function encodeParts(input: Record<string, unknown>, files: Uint8Array[], headers: Headers) {
  const metadata = JSON.stringify(input);
  const hash = createHash('sha256').update(metadata);
  for (const bytes of files) hash.update(bytes);
  const boundary = 'aw-' + hash.digest('hex');
  const field = (name: string) => '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"';
  const chunks: Uint8Array[] = [Buffer.from(field('input') + '\r\n\r\n' + metadata + '\r\n')];
  files.forEach((bytes, i) => chunks.push(Buffer.from(field('file' + i) +
    '; filename="part"\r\nContent-Type: application/octet-stream\r\n\r\n'), bytes, Buffer.from('\r\n')));
  chunks.push(Buffer.from('--' + boundary + '--\r\n'));
  headers.set('Content-Type', 'multipart/form-data; boundary=' + boundary);
  return Buffer.concat(chunks);
}

export async function exportFiles(result: unknown, destination: string, origin: string, headers: Headers) {
  const { id, files } = parseInput(exportManifest, result);
  const [target, number] = id.split('@');
  for (const { path } of files) if (!validTaskFileName(path) || path.includes(':')) throw invalid('Unsafe export path');
  const output = resolve(destination);
  try {
    if (!(await lstat(output)).isDirectory() || (await readdir(output)).length)
      throw invalid('Choose an empty export directory');
  } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  const staging = await mkdtemp(join(dirname(output), '.deliverable-export-'));
  try {
    for (const { path, label } of files) {
      const file = join(staging, path);
      await mkdir(dirname(file), { recursive: true });
      const bytes = await requestBytes(origin, deliverablePartPath(target!, Number(number), label), headers);
      await writeFile(file, bytes, { flag: 'wx' });
    }
    await rename(staging, output);
  } finally { await rm(staging, { recursive: true, force: true }); }
  return { id, path: destination, files };
}
