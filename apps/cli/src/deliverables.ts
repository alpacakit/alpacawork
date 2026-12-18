import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import { externalGroupEntry } from '../../../scripts/app-root.mjs';
import { MAX_FILE_BYTES, deliverablePartPath, exportManifest } from '@alpacawork/contract';
import { validTaskFileName } from '@alpacawork/contract/inputs';
import { parseReportDiff, REPORT_DIFF_SECONDS, summarizeDiffFiles } from '@alpacawork/contract/report-diff';
import { hasCode, parseInput, platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { boundedFile, tooLarge } from './byte-upload.js';
import { captureCommitDiff, type DiffSummary } from './report-diffs.js';
import { requestBytes } from './transport.js';

const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message);
const slash = (path: string) => normalize(path).split(sep).join('/');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

type GithubPullRequest = { canonical: string; number: string; repository: string };
/** A GitHub pull request URL, including links copied from its files, commits or query/hash views. */
function githubPullRequest(value: string): GithubPullRequest | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port !== '' ||
        url.username !== '' || url.password !== '') return null;
    const match = /^\/([^/\s]+)\/([^/\s]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(url.pathname);
    if (!match) return null;
    const owner = match[1]!, repo = match[2]!, number = match[3]!;
    return { canonical: `https://github.com/${owner}/${repo}/pull/${number}`, number,
      repository: repo.replace(/[^A-Za-z0-9._-]/g, '-') };
  } catch { return null; }
}

const GH_OUTPUT_BYTES = 64 * 1024;
/** Reads a pull request's base and head commits. gh only reads; its process group is bounded by the shared deadline. */
function pullRequestCommits(url: string, cwd: string, deadline: number): Promise<{ base: string; head: string } | { reason: string }> {
  return new Promise(resolveResult => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { resolveResult({ reason: 'gh pr view timed out' }); return; }
    let launched: ReturnType<typeof platform.run.spawnGroup>;
    try {
      launched = platform.run.spawnGroup('gh', ['pr', 'view', url, '--json', 'baseRefOid,headRefOid'], {
        cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1' }, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      }, externalGroupEntry(import.meta.url));
    } catch (error) {
      resolveResult({ reason: hasCode(error, 'ENOENT') ? 'gh is not available' : 'gh pr view could not start' });
      return;
    }
    const { child, group } = launched;
    const stop = () => { if (group) platform.run.forceStop(group); };
    const chunks: Buffer[] = [];
    let size = 0, stderr = '', timedOut = false, tooLarge = false, settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { base: string; head: string } | { reason: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      stop();
      resolveResult(result);
    };
    timer = setTimeout(() => { timedOut = true; stop(); }, remaining);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > GH_OUTPUT_BYTES) { tooLarge = true; stop(); return; }
      chunks.push(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => { if (stderr.length < 2048) stderr += chunk.toString('utf8').slice(0, 2048 - stderr.length); });
    child.once('error', error => finish({ reason: hasCode(error, 'ENOENT') ? 'gh is not available' : 'gh pr view could not start' }));
    child.once('exit', stop);
    child.once('close', code => {
      if (timedOut) { finish({ reason: 'gh pr view timed out' }); return; }
      if (tooLarge) { finish({ reason: 'gh pr view output exceeds the limit' }); return; }
      if (code !== 0) {
        const detail = stderr.trim().split('\n')[0];
        finish({ reason: detail || `gh pr view failed${code === null ? '' : ` with exit code ${code}`}` });
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { baseRefOid?: unknown; headRefOid?: unknown };
        const base = typeof parsed.baseRefOid === 'string' ? parsed.baseRefOid.trim() : '';
        const head = typeof parsed.headRefOid === 'string' ? parsed.headRefOid.trim() : '';
        if (!/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(base) || !/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(head)) {
          finish({ reason: 'gh pr view did not return the pull request commits' }); return;
        }
        finish({ base, head });
      } catch { finish({ reason: 'gh pr view returned an invalid answer' }); }
    });
  });
}

/** The pull request's three-dot diff (base...head, as GitHub's Files changed) from the CLI's repository. */
async function pullRequestDiff(url: string, cwd: string, deadline: number): Promise<{ text: string; path: string } | { reason: string }> {
  const pull = githubPullRequest(url);
  if (!pull) return { reason: 'not a GitHub pull request URL' };
  const commits = await pullRequestCommits(pull.canonical, cwd, deadline);
  if ('reason' in commits) return commits;
  const captured = await captureCommitDiff(cwd, { command: url, base: commits.base, head: commits.head, mergeBase: true, url }, deadline);
  return 'reason' in captured ? captured : { ...captured, path: `${pull.repository}-pull-${pull.number}.diff` };
}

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

export type BasePart = { label: string; role: 'whole' | 'change'; path: string | null };
export type ReadBaseParts = (id: string, version?: number) => Promise<readonly BasePart[]>;

/** Expand local paths before the shared command schema validates the JSON metadata. */
export async function prepareParts(command: string, options: Record<string, unknown>, input: Record<string, unknown>,
  readBaseParts?: ReadBaseParts) {
  const files: Uint8Array[] = [], diffs: DiffSummary[] = [];
  const add = command === 'deliverable/add';
  if (!add && command !== 'task/checklist/ok' && command !== 'task/checklist/ng') return { files, diffs };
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
  const pullRequests: { part: ReturnType<typeof reference>; index: number }[] = [];
  if (add) {
    for (const kind of ['commit', 'pr', 'url'] as const) {
      for (const value of values(kind)) {
        const part = reference(kind, value);
        const index = parts.length;
        parts.push(part);
        if (kind === 'pr') pullRequests.push({ part, index });
      }
    }
  }
  const labels = new Set(parts.map(part => part.label));
  for (const part of parts) {
    if (part.label !== undefined) continue;
    const base = part.path!.replace(/[\/\s()<>\[\]#@=:,]/gu, '-');
    let label = base, number = 2;
    while (labels.has(label)) label = base + '-' + number++;
    part.label = label;
    labels.add(label);
  }
  if (pullRequests.length) {
    const deadline = Date.now() + REPORT_DIFF_SECONDS * 1000;
    const takenPaths = new Set(parts.flatMap(part => typeof part.path === 'string' ? [part.path] : []));
    const incomingLabels = new Set(parts.map(part => part.label));
    const dropped = new Set(Array.isArray(input.drop) ? input.drop.map(String) : []);
    const id = typeof input.id === 'string' ? input.id : undefined;
    const basedOn = typeof input.basedOn === 'string' ? input.basedOn : undefined;
    const version = basedOn === undefined ? undefined : /^D[1-9]\d*@([1-9]\d*)$/.exec(basedOn)?.[1];
    let carried: Promise<void> | undefined;
    const carryBasePaths = () => carried ??= (async () => {
      if (!id || !readBaseParts) return;
      const baseParts = await readBaseParts(id, version === undefined ? undefined : Number(version));
      for (const basePart of baseParts) {
        if (basePart.role !== 'whole' || typeof basePart.path !== 'string') continue;
        if (dropped.has(basePart.label) || incomingLabels.has(basePart.label)) continue;
        takenPaths.add(basePart.path);
      }
    })();
    for (const { part, index } of pullRequests) {
      const captured = await pullRequestDiff(part.ref, process.cwd(), deadline);
      if ('reason' in captured) {
        diffs.push({ command: part.ref, attached: false, reason: captured.reason });
        continue;
      }
      await carryBasePaths();
      if (takenPaths.has(captured.path)) {
        diffs.push({ command: part.ref, attached: false, reason: `the captured diff path ${captured.path} is already used by another part` });
        continue;
      }
      takenPaths.add(captured.path);
      parts[index] = { kind: 'file', role: 'whole', label: part.label, path: captured.path };
      files.push(Buffer.from(captured.text));
      const rows = parseReportDiff(captured.text)!.files;
      diffs.push({ command: part.ref, path: captured.path, ...summarizeDiffFiles(rows), omitted: rows.filter(file => !file.kept).length });
    }
  }
  if (parts.length) input[add ? 'parts' : 'evidence'] = parts;
  return { files, diffs };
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
