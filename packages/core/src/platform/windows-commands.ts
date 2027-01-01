import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { hasCode } from '../errors.js';
import { systemExecutable, windowless } from './windows-native.js';
import { windowsTerminalPath } from './windows-terminal-path.js';
import { windowsPaths } from './windows-user.js';
import type { Environment, HostAdapter } from './types.js';

const required = ['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'OS'];
const environmentKey = (name: string) => name.toUpperCase();
const defaultExtensions = '.COM;.EXE;.BAT;.CMD';
function normalized(env: Environment): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [environmentKey(key), value]));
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
function executablePaths(command: string, env: Environment, cwd = process.cwd()): string[] {
  const variables = normalized(env);
  const extensions = (variables.PATHEXT ?? defaultExtensions).split(';').filter(ext => /^\.(com|exe|cmd|bat)$/i.test(ext));
  const names = path.extname(command) ? [command] : extensions.map(ext => command + ext);
  const directories = /[/\\:]/.test(command) ? [cwd] : (variables.PATH ?? '').split(';')
    .map(value => value.replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const found = new Map<string, string>();
  for (const directory of directories) for (const name of names) {
    const result = path.resolve(cwd, directory, name);
    if (!found.has(result.toUpperCase())) found.set(result.toUpperCase(), result);
  }
  return [...found.values()];
}
function find(command: string, env: Environment, cwd?: string): string[] {
  return executablePaths(command, env, cwd).filter(isFile);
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

export const windowsCommands: HostAdapter['commands'] = {
  supportsRepositoryBuild: false,
  path: env => normalized(env).PATH ?? '',
  terminalPath: async () => windowsTerminalPath(),
  runPath(value, node, releaseBin) {
    const directories: string[] = [];
    for (const directory of [path.dirname(node), releaseBin, ...value.split(';')]) {
      if (directory && !directories.some(existing => windowsPaths.same(existing, directory))) directories.push(directory);
    }
    return directories.join(';');
  },
  pathDelimiter: ';',
  defaultPath: () => path.dirname(systemExecutable('cmd.exe')),
  npmCli: node => path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  npmConfig(source, _node, home) {
    const env = normalized(source);
    return { userConfig: env.NPM_CONFIG_USERCONFIG ?? path.join(home, '.npmrc'),
      globalConfig: env.NPM_CONFIG_GLOBALCONFIG ?? path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm', 'etc', 'npmrc') };
  },
  executablePaths,
  find,
  plan(executable, args, source = process.env, cwd = process.cwd()) {
    const env = childEnvironment(source);
    const options = { env, windowsHide: windowless.windowsHide };
    const file = windowsPaths.isAbsolute(executable) ? executable : find(executable, env, cwd)[0];
    if (!file || !isFile(file)) throw Object.assign(new Error(`Executable not found: ${executable}`), { code: 'ENOENT' });
    const extension = path.extname(file).toLowerCase();
    if (extension === '.cmd' || extension === '.bat') {
      const entry = extension === '.cmd' ? npmNodeEntry(file) : null;
      if (entry) {
        const local = path.join(path.dirname(file), 'node.exe');
        const node = isFile(local) ? local : find('node.exe', env, cwd)[0] ?? process.execPath;
        return { command: node, args: [entry, ...args], ...options };
      }
      if (args.some(arg => /["%!\x00-\x1f]/.test(arg)) || file.includes('%'))
        throw new Error('The batch command contains an argument cmd.exe cannot represent safely');
      const line = [file, ...args].map(word => windowsArgument(word)).join(' ');
      return { command: systemExecutable('cmd.exe'), args: ['/d', '/v:off', '/s', '/c', '"' + line + '"'],
        ...options, windowsVerbatimArguments: true };
    }
    if (extension !== '.exe' && extension !== '.com')
      throw Object.assign(new Error(`Unsupported executable type: ${file}`), { code: 'ENOEXEC' });
    return { command: file, args: [...args], ...options };
  },
  npmGlobalModules: prefix => path.join(prefix, 'node_modules'),
  npmDirectory: prefix => prefix,
  browser: (url, env) => windowsCommands.plan(systemExecutable('rundll32.exe'), ['url.dll,FileProtocolHandler', url], env),
  environmentKey,
  containsPath: (command, folder) => command.replaceAll('/', '\\').toUpperCase().includes(folder.toUpperCase()),
  childEnvironment,
  // Display argv as text. Task Scheduler and batch execution validate their own inputs.
  quote: value => windowsArgument(value),
};
