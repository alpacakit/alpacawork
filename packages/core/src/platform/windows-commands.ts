import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { hasCode } from '../errors.js';
import { systemExecutable } from './windows-native.js';
import { windowsPaths } from './windows-user.js';
import type { Environment, HostAdapter } from './types.js';

const required = ['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'OS'];
const defaultExtensions = '.COM;.EXE;.BAT;.CMD';
function normalized(env: Environment): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
}
function childEnvironment(env: Environment, inherited: Environment = process.env): NodeJS.ProcessEnv {
  const result = normalized(env), defaults = normalized(inherited);
  for (const name of required) if (result[name] === undefined && defaults[name] !== undefined) result[name] = defaults[name];
  return result;
}
function isFile(value: string): boolean {
  try { return statSync(value).isFile(); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].some(code => hasCode(error, code))) return false;
    throw error;
  }
}
function find(command: string, env: Environment, cwd = process.cwd()): string[] {
  const variables = normalized(env);
  const extensions = (variables.PATHEXT ?? defaultExtensions).split(';').filter(ext => /^\.[a-z0-9]+$/i.test(ext));
  const names = path.extname(command) ? [command] : extensions.map(ext => command + ext);
  const directories = /[/\\:]/.test(command) ? [cwd] : (variables.PATH ?? '').split(';')
    .map(value => value.replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const found = new Map<string, string>();
  for (const directory of directories) for (const name of names) {
    const result = path.resolve(cwd, directory, name);
    if (!found.has(result.toUpperCase()) && isFile(result)) found.set(result.toUpperCase(), result);
  }
  return [...found.values()];
}
function head(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString('utf8');
  } finally { closeSync(fd); }
}
function npmNodeEntry(file: string): string | null {
  const shim = head(file);
  if (!/SET "_prog=%dp0%\\node\.exe"/i.test(shim) || !/SET "_prog=node"/i.test(shim)) return null;
  const target = /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%"\s+"%dp0%\\([^"\r\n]+)" %\*\r?$/im.exec(shim)?.[1];
  if (!target) return null;
  const entry = path.resolve(path.dirname(file), target);
  return isFile(entry) && /^#!\s*(?:\/usr\/bin\/env\s+)?node(?:\.exe)?\s*$/i.test(head(entry).split('\n')[0]!) ? entry : null;
}

/** Windows C-runtime argv quoting, also used by Task Scheduler's Exec action. */
export function windowsArgument(value: string, quote = '\\"'): string {
  return '"' + value.replace(/(\\*)("|$)/g, (_, preceding: string, end: string) =>
    preceding + preceding + (end ? quote : '')) + '"';
}
function batchArgument(value: string, executable = false): string {
  if (/[\0\r\n]/.test(value) || (executable && /["\t]/.test(value))) throw new Error('Invalid command line for cmd.exe');
  const quoted = executable ? '"' + value + '"' : windowsArgument(value, '""');
  // Break percent-variable expansion while preserving each literal percent. Keep quoting balanced when
  // the batch script forwards its argv (the technique used by cross-spawn's batch-argument escaping).
  return quoted.replaceAll('%', '%%cd:~,%');
}

export const windowsCommands: HostAdapter['commands'] = {
  path: env => normalized(env).PATH ?? '',
  pathDelimiter: ';',
  find,
  plan(executable, args, source = process.env) {
    const env = childEnvironment(source);
    const file = windowsPaths.isAbsolute(executable) ? executable : find(executable, env)[0];
    if (!file || !isFile(file)) throw Object.assign(new Error(`Executable not found: ${executable}`), { code: 'ENOENT' });
    const extension = path.extname(file).toLowerCase();
    if (extension === '.cmd' || extension === '.bat') {
      const entry = extension === '.cmd' ? npmNodeEntry(file) : null;
      if (entry) {
        const local = path.join(path.dirname(file), 'node.exe');
        const node = isFile(local) ? local : find('node.exe', env)[0] ?? process.execPath;
        return { command: node, args: [entry, ...args], env };
      }
      // cmd's dynamic CD variable is needed for literal percent expansion, even if the caller exports CD.
      delete env.CD;
      const line = [batchArgument(file, true), ...args.map(arg => batchArgument(arg))].join(' ');
      return { command: systemExecutable('cmd.exe'), args: ['/d', '/v:off', '/s', '/c', '"' + line + '"'],
        env, windowsVerbatimArguments: true };
    }
    if (extension === '.ps1') return { command: systemExecutable('WindowsPowerShell/v1.0/powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-File', file, ...args], env };
    return { command: file, args: [...args], env };
  },
  npmDirectory: prefix => prefix,
  browser: url => ({ command: systemExecutable('rundll32.exe'), args: ['url.dll,FileProtocolHandler', url] }),
  childEnvironment,
  quote: value => "'" + value.replaceAll("'", "''") + "'",
};
