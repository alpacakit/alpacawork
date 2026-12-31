/**
 * HTTP adapter for Task file bytes. The server authorizes each request (a read as a read of its Task, a write as
 * file.write before its bytes are read, and again by the grant it returns in the transaction that reserves the write)
 * and invalidates caches. A route takes only its own query parameters.
 */
import { BYTE_HEADERS, fileBytesResponse, fileOpenedResponse, fileRequestOptions, SANDBOX, streamOpenedFile } from './file-response.js';
import type { Mutate } from './lifecycle.js';
import type { Hono } from 'hono';
import { fileKind, fileStreams } from '@alpacawork/contract';
import { byteBinding } from '@alpacawork/contract/commands';
import { taskIdSchema } from '@alpacawork/contract';
import { taskFileInput } from '@alpacawork/contract/inputs';
import { PAGE_HANDED_KEYS } from '@alpacawork/contract/task-file-route';
import { reportDiffHead } from '@alpacawork/contract/report-diff';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import { requirePublished, FileJournal, fileDigest, type WriteGrant } from '../control/file-journal.js';
import { attachmentLimit, fileTooLarge } from '../agents-settings.js';
import { codeRoots, readCodeBytes, readCodeFile } from '../control/code-files.js';
import { openTaskFile, saveTaskAttachment } from '../control/task-files.js';
import { readOpenedFile } from '../raw/storage.js';

export async function boundedBytes(request: Request, limit: number): Promise<Buffer> {
  const declared=Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared>limit) throw fileTooLarge(limit);
  const chunks: Buffer[]=[]; let size=0;
  for await (const chunk of request.body ?? []) {
    const bytes=Buffer.from(chunk); size+=bytes.length;
    if (size>limit) throw fileTooLarge(limit);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks,size);
}

/**
 * The query parameters of a request, when it sends only those its route takes: any other (an old `?project=` among
 * them) is refused, never read past.
 */
function queryOf(request: Request, allowed: readonly string[]): URLSearchParams {
  const query = new URL(request.url).searchParams;
  const unknown = [...new Set(query.keys())].filter(key => !allowed.includes(key));
  if (unknown.length) throw new Problem(PROBLEM_CODE.invalidInput, `Unknown query parameter: ${unknown.join(', ')}`, undefined,
    { reason: { kind: 'unknown_query_parameter', unknown: String(unknown.join(', ')) }, issues: unknown.map(key => ({ path: key, code: 'unrecognized_keys', message: `${key} is not taken here` })) });
  return query;
}

/** The client's operation ID a mutation needs. A route asks at the point its refusals are ordered: PUT before the body, an attachment after it. */
export function requiredOpId(request: Request): string {
  const value = request.headers.get('X-Alpacawork-Op-Id');
  if (!value?.trim()) throw new Problem(PROBLEM_CODE.invalidInput, 'Operation ID is required', undefined, { reason: { kind: 'operation_id_required' } });
  return value;
}

type FileRouteOptions = {
  /** Refuses a read of the Task's files, or allows it. */
  authorizeRead: (request: Request, task: string) => void | Promise<void>;
  /**
   * Refuses a write of the Task's files before its bytes are read, or returns the grant the write is authorized by
   * again where it is reserved.
   */
  authorizeWrite: (request: Request, task: string, path?: string) => WriteGrant | Promise<WriteGrant>;
  mcpRead?: (request: Request, task: string, path: string) => Promise<unknown> | undefined;
  changed: (task: string) => void | Promise<void>;
  mutate?: Mutate;
  links?: (request: Request, value: unknown) => unknown;
};

export function installTaskFileRoutes(api: Hono, root: string, options: FileRouteOptions) {
  const mutate: Mutate = options.mutate ?? (async work => work());
  const journal = new FileJournal(root);
  journal.recover();
  const downloadFile = byteBinding('task/file/get');
  api.on(downloadFile.method, downloadFile.path, async c => {
    // `v` is the revision a reader adds so that a changed file is read again.
    // `part=head`: a diff file's report header alone (reportDiffHead), what its summary reads without the patch's rows.
    const query = queryOf(c.req.raw, [...downloadFile.query!, 'frame', 'v', 'part', 'download']);
    const { task, name } = parseInput(taskFileInput,
      { task: c.req.param('task'), name: query.get('path') ?? '' });
    await options.authorizeRead(c.req.raw, task);
    const mcpRead = options.mcpRead?.(c.req.raw, task, name);
    if (mcpRead) return c.json(await mcpRead, 200);
    const download = query.get('download');
    if (download !== null && (download !== '1' || query.has('frame') || query.has('part')))
      throw new Problem(PROBLEM_CODE.invalidInput, 'download=1 reads the original file without frame or part', undefined,
        { reason: { kind: 'request_parameters_invalid' } });
    const part = query.get('part');
    if (part !== null && (part !== 'head' || fileKind(name) !== 'diff'))
      throw new Problem(PROBLEM_CODE.invalidInput, 'part=head is taken for a diff file only', undefined,
        { reason: { kind: 'unknown_query_parameter', unknown: 'part' }, issues: [{ path: 'part', code: 'invalid_value', message: 'part=head is taken for a diff file only' }] });
    const request = fileRequestOptions(c.req.raw, query);
    // Media and explicit original downloads stream at any size; the attachment limit bounds documents read whole.
    if (fileStreams(name) || download === '1') {
      const { fd, size, revision } = await openTaskFile(root, task, name);
      return streamOpenedFile(name, fd, size, { ...request, revision });
    }
    const limit = attachmentLimit(root);
    try {
      return journal.withTaskFile(task, name, file => {
        const frame = name.toLowerCase().endsWith('.html') && query.get('frame') === '1';
        if (!frame && part === null) return fileOpenedResponse(name, file, limit, request);
        const text = new TextDecoder().decode(readOpenedFile(file.fd, file.size, limit));
        if (frame) return htmlFrameResponse(text);
        return c.body(reportDiffHead(text), 200, { 'Content-Type': 'text/plain; charset=utf-8', ...BYTE_HEADERS,
          'Content-Security-Policy': SANDBOX });
      });
    } catch (error) {
      throw error instanceof Problem && error.code === PROBLEM_CODE.tooLarge ? fileTooLarge(limit) : error;
    }
  });
  // A file of the Task's code locations its words name (code-files.ts), read only; and those places, for the screen to
  // know which paths it may offer to open. `download=1`: the same file, refused alike, saved as stored under its name.
  api.get('/api/tasks/:task/code', async c => {
    const query = queryOf(c.req.raw, ['path', 'download']);
    const task = parseInput(taskFileInput, { task: c.req.param('task'), name: 'code' }).task;
    await options.authorizeRead(c.req.raw, task);
    const path = query.get('path') ?? '', download = query.get('download');
    if (download !== null && download !== '1') throw new Problem(PROBLEM_CODE.invalidInput, 'download=1 saves the original file', undefined,
      { reason: { kind: 'request_parameters_invalid' } });
    if (download) return fileBytesResponse(path, readCodeBytes(root, task, path), { download: true });
    return c.body(readCodeFile(root, task, path), 200, { 'Content-Type': 'text/plain; charset=utf-8', ...BYTE_HEADERS,
      'Content-Security-Policy': SANDBOX });
  });
  api.get('/api/tasks/:task/code-roots', async c => {
    queryOf(c.req.raw, []);
    const task = parseInput(taskFileInput, { task: c.req.param('task'), name: 'code' }).task;
    await options.authorizeRead(c.req.raw, task);
    return c.json({ roots: codeRoots(root, task) }, 200, BYTE_HEADERS);
  });
  const uploadFile = byteBinding('task/file/put');
  api.on(uploadFile.method, uploadFile.path, async c => {
    const { task, name } = parseInput(taskFileInput,
      { task: c.req.param('task'), name: queryOf(c.req.raw, uploadFile.query!).get('path') ?? '' });
    const grant = await options.authorizeWrite(c.req.raw, task, name);
    const opId = requiredOpId(c.req.raw);
    const bytes = await boundedBytes(c.req.raw, attachmentLimit(root));
    const digest = fileDigest(bytes);
    if (c.req.header(uploadFile.contentDigest!) !== digest)
      throw new Problem(PROBLEM_CODE.invalidInput, 'Content digest differs', undefined, { reason: { kind: 'content_digest_differs' } });
    const expectedDigest = c.req.header(uploadFile.headers!.expectedDigest!);
    if (expectedDigest !== undefined && !/^[0-9a-f]{64}$/.test(expectedDigest))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Invalid expected digest', undefined, { reason: { kind: 'invalid_expected_digest' } });
    const result = { path: name, bytes: bytes.length, digest };
    const outcome = await mutate(() => journal.putTaskFile({ task, name, opId, bytes, expectedDigest, result, grant }));
    requirePublished(outcome);
    await options.changed(task);
    return c.json(outcome.body, outcome.status as 200);
  });
}

export function htmlFrameResponse(text: string): Response {
  // Keep the document's parsing mode while installing the bridge before any author script.
  const doctype = /^(?:\uFEFF)?(?:[\t\n\f\r ]|<!--(?:[^-]|-(?!->))*-->)*<!doctype\s+[^>]*>/i.exec(text);
  const insertAt = doctype?.[0].length ?? 0;
  const html = text.slice(0, insertAt) + FRAME_SCRIPT + text.slice(insertAt);
  return new Response(new TextEncoder().encode(html), { headers: {
    'Content-Type': 'text/html; charset=utf-8', ...BYTE_HEADERS,
    'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
      "img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  } });
}

const FRAME_SCRIPT = `<script>(()=>{try{localStorage}catch(e){const m=new Map();Object.defineProperty(window,"localStorage",{configurable:true,` +
  `value:{getItem:(k)=>m.has(k)?m.get(k):null,setItem:(k,v)=>{m.set(k,String(v))},removeItem:(k)=>{m.delete(k)},clear:()=>m.clear()}});}` +
  `const contentHeight=()=>{
    const body=document.body;
    const root=document.documentElement;
    const bodyBox=body.getBoundingClientRect();
    const bodyStyle=getComputedStyle(body);
    let height=bodyBox.bottom+scrollY+(parseFloat(bodyStyle.marginBottom)||0);
    // Out-of-flow elements can extend the root's scrolling area without enlarging the body.
    // At the viewport floor, measure root-positioned elements directly to keep that extent.
    if(root.scrollHeight>innerHeight){
      height=Math.max(height,root.scrollHeight);
    }else if(height<innerHeight){
      if(document.compatMode==="CSS1Compat"&&bodyStyle.overflowY==="visible"){
        height=Math.max(height,bodyBox.top+scrollY+body.scrollHeight);
      }
      for(const element of body.querySelectorAll("*")){
        if((element.offsetParent===body||element.offsetParent===root)&&getComputedStyle(element).position==="absolute"){
          height=Math.max(height,element.getBoundingClientRect().bottom+scrollY);
        }
      }
    }
    return height;
  };
  const assign=(height)=>parent.postMessage({alpacaworkFrame:1,height:Math.ceil(height)},"*");
  // A page sized from the viewport moves whenever we resize the frame, and following it never ends.
  // So movement soon after a resize is held until it stops, and each further resize is a trial, a small step first.
  // Content that moved in a trial and returns with the frame follows the viewport, and the frame stays there.
  // Content that does not return changed by itself.
  const responseMs=200,firstStep=40;
  let width=innerWidth,viewport=innerHeight,resizedAt=-Infinity,content,moves=0,timer,trial;
  const resize=(height)=>{
    assign(height);
    // The frame may already be at its limit, and then no resize arrives.
    timer=setTimeout(settle,responseMs);
  };
  const settle=()=>{
    timer=undefined;
    const height=contentHeight(),gap=Math.ceil(height)-innerHeight;
    if(trial?.reverted&&height!==trial.content)trial=undefined;
    if(gap===0){
      trial=undefined;
    }else if(!trial){
      trial={viewport:innerHeight,content:height,full:false,reverted:false};
      resize(innerHeight+Math.max(-firstStep,Math.min(firstStep,gap)));
    }else if(height!==trial.content){
      trial.reverted=true;
      resize(trial.viewport);
    }else if(!trial.full&&!trial.reverted){
      trial={viewport:innerHeight,content:height,full:true,reverted:false};
      resize(height);
    }
  };
  const measure=()=>{
    // A page still being parsed is shorter than it will be, and one sized with vh never grows back.
    if(!document.body||document.readyState==="loading")return;
    const height=contentHeight(),moved=height!==content,resized=innerHeight!==viewport;
    if(innerWidth!==width){
      resizedAt=-Infinity;
    }else if(resized){
      resizedAt=performance.now();
      moves=0;
    }
    if(moved)moves++;
    width=innerWidth;
    viewport=innerHeight;
    content=height;
    if(!moved&&!resized)return;
    timer=clearTimeout(timer);
    // Content that keeps moving while the frame stands still is changing by itself.
    if(moves>2||performance.now()-resizedAt>responseMs){
      trial=undefined;
      if(moved&&Math.ceil(height)!==innerHeight)assign(height);
    }else timer=setTimeout(settle,responseMs);
  };
  let queued=false;
  const schedule=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;measure()});};
  addEventListener("resize",schedule);
  // The keys HtmlFrame.tsx takes for the screen, unless an element of the page used them. On a Mac, Ctrl edits the text there.
  addEventListener("keydown",(event)=>{
    const {metaKey,ctrlKey,altKey,shiftKey,repeat}=event,key=event.key?.toLowerCase();
    if(event.defaultPrevented||!(metaKey||ctrlKey&&!/Mac|iPhone|iPad/.test(navigator.platform))||altKey||!${JSON.stringify(PAGE_HANDED_KEYS)}.includes((shiftKey?"shift+":"")+key))return;
    event.preventDefault();
    parent.postMessage({alpacaworkFrame:1,shortcut:{key,metaKey,ctrlKey,shiftKey,repeat}},"*");
  });
  // Interactive CSS can move content without mutating the DOM or resizing the body.
  for(const event of ["load","input","change","focusin","focusout","pointerover","pointerout","pointerdown","pointerup","transitionend","animationend"]){
    addEventListener(event,schedule,true);
  }
  addEventListener("DOMContentLoaded",()=>{
    const body=document.body;
    if(!body)return;
    new ResizeObserver(schedule).observe(body,{box:"border-box"});
    new MutationObserver(schedule).observe(document.documentElement,{attributes:true,childList:true,characterData:true,subtree:true});
    schedule();
  });
})();</script>`;

/** Install in place of the old attachment routes so every mutation has a client operation ID. */
export function installAttachmentFileRoutes(api: Hono, root: string, options: FileRouteOptions) {
  const mutate: Mutate = options.mutate ?? (async work => work());
  const uploadAttachment = byteBinding('task/attachment/put');
  api.on(uploadAttachment.method, uploadAttachment.path, async c => {
    const task = parseInput(taskIdSchema, c.req.param('task')), query = queryOf(c.req.raw, uploadAttachment.query!);
    const grant=await options.authorizeWrite(c.req.raw,task);
    const bytes = await boundedBytes(c.req.raw,attachmentLimit(root));
    const result=await mutate(() => saveTaskAttachment(root,task,query.get('requestId') ?? '',
      query.get('name') ?? '',bytes,requiredOpId(c.req.raw),grant));
    await options.changed(task);
    return c.json(options.links?.(c.req.raw, result) ?? result, 200);
  });
}
