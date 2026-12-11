/** One bounded process-group/pipe transport for managed npm operations. Never return diagnostics. */
import { backendEntry } from '../app-paths.js';
import { platform } from '@alpacawork/core';
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export type NpmProcessFailure = 'aborted' | 'spawn_failed' | 'process_failed' | 'output_limit' | 'cleanup_failed';
export type NpmProcessResult = { ok: true; stdout: string } | { ok: false; kind: NpmProcessFailure; exitCode?: number; npmCode?: string; httpStatus?: number };
export function npmEnvironment(environment: Readonly<NodeJS.ProcessEnv>, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...environment, HOME: home };
  delete env.NODE_OPTIONS; delete env.NODE_PATH; delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  return env;
}
export function npmArguments(request: { userConfig: string; globalConfig: string; fetchTimeoutMs?: number }, root: string): string[] {
 return [`--userconfig=${request.userConfig}`, `--globalconfig=${request.globalConfig}`,
  `--cache=${root}/cache`, `--logs-dir=${root}/logs`, '--logs-max=0', '--loglevel=silent', '--timing=false',
  '--update-notifier=false', '--audit=false', '--fund=false', '--ignore-scripts=true', '--strict-ssl=true',
  '--fetch-retries=0', `--fetch-timeout=${request.fetchTimeoutMs ?? 10000}`, '--offline=false',
  '--prefer-offline=false', '--prefer-online=true', '--workspaces=false', '--replace-registry-host=never'];
}
export function runNpmProcess(request: { nodeExecutable: string; npmCli: string; args: string[]; cwd: string;
  environment: NodeJS.ProcessEnv; signal?: AbortSignal; maxStdoutBytes: number; maxFileBytes?: number }): Promise<NpmProcessResult> {
  return new Promise(resolve => {
      if (request.signal?.aborted) { resolve({ ok: false, kind: 'aborted' }); return; }
      let launched;
      try {
        const args = [request.npmCli, ...request.args];
        const launch = request.maxFileBytes ? platform.commands.fileLimit(request.nodeExecutable, args, request.maxFileBytes)
          : { command: request.nodeExecutable, args };
        launched = platform.run.spawnGroup(launch.command, launch.args, {
          cwd: request.cwd, env: request.environment, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
        }, { externalEntry: backendEntry('windows-run') });
      } catch { resolve({ ok: false, kind: 'spawn_failed' }); return; }
      const { child, group } = launched;
      const stdoutPipe = child.stdout!, stderrPipe = child.stderr!;
      const chunks: Buffer[] = [];
      let size = 0;
      let failure: NpmProcessFailure | undefined;
      let settled = false;
      let closeDeadline: ReturnType<typeof setTimeout> | undefined;
      const kill = () => {
        if (group) {
          try { platform.run.forceStop(group); }
          catch { failure = 'cleanup_failed'; }
        }
      };
      // exit does not imply pipe close: a descendant may have escaped the owned process group.
      // Limit our wait and report that incomplete cleanup, without trying to discover unrelated processes.
      const terminate = () => {
        kill();
        closeDeadline ??= setTimeout(() => finish(null, true), 250);
      };
      const onAbort = () => { failure ??= 'aborted'; terminate(); };
      request.signal?.addEventListener('abort', onAbort, { once: true });
      const onData = (chunk: Buffer) => {
        size += chunk.length;
        if (size > request.maxStdoutBytes) { failure ??= 'output_limit'; terminate(); return; }
        if (!failure) chunks.push(chunk);
      };
      stdoutPipe.on('data', onData);
      // Drain without retaining: npm error text can contain credentials, URLs and config values.
      stderrPipe.resume();
      const onError = () => { failure ??= 'spawn_failed'; terminate(); };
      const onPipeError = () => { failure ??= 'process_failed'; terminate(); };
      const onExit = () => terminate();
      const onClose = (code: number | null) => finish(code);
      child.on('error', onError);
      stdoutPipe.on('error', onPipeError);
      stderrPipe.on('error', onPipeError);
      child.on('exit', onExit);
      child.once('close', onClose);
      const finish = (code: number | null, incomplete = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(closeDeadline);
        request.signal?.removeEventListener('abort', onAbort);
        child.removeListener('exit', onExit);
        child.removeListener('error', onError);
        child.removeListener('close', onClose);
        stdoutPipe.removeListener('data', onData);
        stdoutPipe.removeListener('error', onPipeError);
        stderrPipe.removeListener('error', onPipeError);
        if (incomplete) {
          // Destroy only our read ends. This cannot prove that an escaped descendant stopped.
          stdoutPipe.destroy(); stderrPipe.destroy(); child.unref(); chunks.length = 0;
          resolve({ ok: false, kind: 'cleanup_failed' }); return;
        }
        if (failure || request.signal?.aborted) { chunks.length = 0; resolve({ ok: false, kind: failure ?? 'aborted' }); return; }
        const stdout = Buffer.concat(chunks).toString('utf8');
        if (code !== 0) {
          const rejected: Exclude<NpmProcessResult, {ok: true}> = { ok: false, kind: 'process_failed' };
          if (code !== null) rejected.exitCode = code;
          try {
            const data: unknown = JSON.parse(stdout);
            const npmCode = record(data) && record(data.error) ? data.error.code : undefined;
            // Return only recognized machine codes; never arbitrary registry/npm messages.
            if (typeof npmCode === 'string' && /^(?:E[45][0-9]{2}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EINTEGRITY|FETCH_ERROR|EJSONPARSE|INVALID_JSON|ERR_SOCKET_TIMEOUT)$/.test(npmCode)) {
              rejected.npmCode = npmCode;
              if (/^E[45][0-9]{2}$/.test(npmCode)) rejected.httpStatus = Number(npmCode.slice(1));
            }
          } catch { /* No safe npm machine code. */ }
          resolve(rejected);
        } else resolve({ ok: true, stdout });
        chunks.length = 0;
      };
      if (request.signal?.aborted) onAbort();
});
}
