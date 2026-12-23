import type { RawValueMap } from '@alpacakit/channels';
import { MAX_FILE_BYTES, versionRef } from '@alpacawork/contract';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { ControlStore } from '@alpacawork/db';
import type { Caller } from '../control/authorize.js';
import { openDeliverableFile } from '../control/deliverable-blobs.js';
import { readDeliverableGitDiff } from '../control/deliverable-reads.js';
import { attachmentLimit, fileTooLarge } from '../agents-settings.js';
import { fileRequestOptions, streamOpenedFile } from './file-response.js';
import { closeSync } from 'node:fs';
import { readOpenedFile } from '../raw/storage.js';
import { boundedBytes, htmlFrameResponse } from './file-routes.js';

const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message, undefined,
  { reason: { kind: 'request_parameters_invalid' } });
const metadataLimit = 512 * 1024;

/** The JSON names no content handles. File indices count only file parts, in metadata order. */
export async function commandUpload(request: Request, limit: number) {
  const bytes = await boundedBytes(request, MAX_FILE_BYTES + metadataLimit * 2);
  let form: FormData;
  try {
    const data = new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.length);
    form = await new Response(data, { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
  } catch { throw invalid('Malformed multipart request'); }
  const input = form.get('input');
  if (typeof input !== 'string' || form.getAll('input').length !== 1) throw invalid('Expected one input JSON field');
  if (Buffer.byteLength(input) > metadataLimit) throw fileTooLarge(metadataLimit);
  let values: RawValueMap;
  try { values = JSON.parse(input); } catch { throw invalid('Expected JSON metadata'); }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw invalid('Expected command parameters');
  const files = new Map<string, File>();
  for (const [key, file] of form) {
    if (key === 'input') continue;
    if (typeof file === 'string' || files.has(key)) throw invalid('Expected unique file parts');
    if (file.size > limit) throw fileTooLarge(limit);
    files.set(key, file);
  }
  const uploads: Uint8Array[] = [];
  for (let i = 0; i < files.size; i++) {
    const file = files.get('file' + i);
    if (!file) throw invalid('Expected consecutive file fields starting at file0');
    uploads.push(new Uint8Array(await file.arrayBuffer()));
  }
  return { values, uploads };
}

/** The Git diff of a stored commit or pull-request part, as JSON `{ diff }`. */
export async function deliverableGitDiff(root: string, caller: Caller, id: string, version: string, label: string) {
  parseInput(versionRef, id + '@' + version);
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try {
    return { diff: await readDeliverableGitDiff(store, caller, Number(id.slice(1)), Number(version), label) };
  } finally { store.close(); }
}

export function deliverableFileResponse(root: string, caller: Caller, request: Request, id: string, version: string, label: string) {
  parseInput(versionRef, id + '@' + version);
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try {
    const key = Number(id.slice(1)), n = Number(version);
    const file = openDeliverableFile(store, caller, key, n, label);
    const query = new URL(request.url).searchParams;
    if (query.get('frame') === '1' && file.name.toLowerCase().endsWith('.html')) {
      try {
        if (query.has('download')) throw invalid('Choose a frame or a download');
        return htmlFrameResponse(readOpenedFile(file.fd, file.size, attachmentLimit(root)).toString('utf8'));
      } finally { closeSync(file.fd); }
    }
    return streamOpenedFile(file.name, file.fd, file.size, { ...fileRequestOptions(request, query), revision: file.digest });
  } finally { store.close(); }
}
