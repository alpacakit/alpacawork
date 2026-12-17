import { createRequire } from 'node:module';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const windowless = { windowsHide: true } as const;

type Koffi = typeof import('koffi');
const require = createRequire(import.meta.url);
let ffi: Koffi | undefined;
export const koffi = () => ffi ??= require('koffi') as Koffi;
export function loadReleaseNativeRuntime(release: string): void {
  ffi = createRequire(join(release, 'package.json'))('koffi') as Koffi;
}
const libraries = new Map<string, import('koffi').LibraryHandle>();
export function native(library: string) {
  let handle = libraries.get(library);
  if (!handle) { handle = koffi().load(library); libraries.set(library, handle); }
  return handle;
}

/** A detached entry supplies the invisible console inherited by its console-mode children. */
export function attachHiddenConsole(): void {
  const dll = native('kernel32.dll');
  const options = Buffer.alloc(12);
  options.writeUInt32LE(2); // ALLOC_CONSOLE_MODE_NO_WINDOW
  let allocate;
  try { allocate = dll.func('int AllocConsoleWithOptions(const void *, void *)'); }
  catch {
    // Older Windows uses the entry's SW_HIDE startup setting when allocating its console.
    check(dll.func('int AllocConsole()')(), 'AllocConsole');
    return;
  }
  const result = Buffer.alloc(4);
  const status = allocate(options, result);
  if (status !== 0 || result.readUInt32LE() === 0)
    throw new Error(`Cannot allocate a hidden console: HRESULT ${status}`);
}

export type Handle = number | bigint;
let kernel: ReturnType<typeof loadKernel> | undefined;
export const kernel32 = () => kernel ??= loadKernel();
function loadKernel() {
  const dll = native('kernel32.dll');
  return {
    error: dll.func('uint32_t GetLastError()'),
    close: dll.func('int CloseHandle(intptr_t)'),
    wait: dll.func('uint32_t WaitForSingleObject(intptr_t, uint32_t)'),
  };
}

const errno: Record<number, string> = {
  2: 'ENOENT', 3: 'ENOENT', 5: 'EACCES', 6: 'EBADF', 32: 'EBUSY', 80: 'EEXIST', 183: 'EEXIST',
};
export function windowsError(operation: string, win32 = kernel32().error()): Error {
  return Object.assign(new Error(`${operation}: Windows error ${win32}`), { win32, code: errno[win32] ?? `WIN32_${win32}` });
}
export function check<T extends Handle>(value: T, operation: string): T {
  if (value === 0 || value === 0n || value === -1 || value === -1n) throw windowsError(operation);
  return value;
}
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export const systemExecutable = (name: string) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);
export const POWER_SHELL_TIMEOUT_MS = 8000;
export const powerShellExecutable = () => systemExecutable('WindowsPowerShell/v1.0/powershell.exe');
export function powerShellArgs(script: string): string[] {
  const encoded = Buffer.from("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " + script, 'utf16le').toString('base64');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
}
export function powerShell(script: string, env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(powerShellExecutable(), powerShellArgs(script),
    { env, encoding: 'utf8', windowsHide: windowless.windowsHide, timeout: POWER_SHELL_TIMEOUT_MS });
  if (result.error) throw result.error;
  return result;
}
