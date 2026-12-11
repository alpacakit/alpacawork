import { homedir } from 'node:os';
import { lstatSync, realpathSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { inspectPrivateFileFdWin32, restrictPrivateFileWin32, workspaceLocationIssueWin32 } from './windows-boundaries.js';
import { native, powerShell, windowsError } from './windows-native.js';
import type { HostAdapter } from './types.js';

const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/i;
const absolute = (value: string) => /^[a-z]:[/\\]/i.test(value) || /^[/\\]{2}[^/\\?.]+[/\\][^/\\]+/.test(value);
function key(value: string): string {
  const stripped = value.startsWith('\\\\?\\UNC\\') ? '\\\\' + value.slice(8)
    : value.startsWith('\\\\?\\') || value.startsWith('\\??\\') ? value.slice(4)
      : value;
  const normalized = path.resolve(stripped);
  return normalized.replace(/[\\]+$/, '');
}
let compare: ((a: string, aLength: number, b: string, bLength: number, ignoreCase: number) => number) | undefined;
function sameName(a: string, b: string): boolean {
  if (a === b) return true;
  compare ??= native('kernel32.dll').func('int CompareStringOrdinal(str16, int, str16, int, int)');
  const result = compare(a, a.length, b, b.length, 1);
  if (!result) throw windowsError('CompareStringOrdinal');
  return result === 2;
}

export const windowsPaths: HostAdapter['paths'] = {
  isAbsolute: absolute,
  normalize(value) {
    if (!absolute(value)) throw new Error(`Expected an absolute Windows path: ${value}`);
    return realpathSync.native(value).replace(/^[a-z]:/i, drive => drive.toUpperCase());
  },
  same: (a, b) => sameName(key(a), key(b)),
  contains(directory, value) {
    const root = key(directory), candidate = key(value);
    return sameName(root, candidate) ||
      candidate[root.length] === '\\' && sameName(root, candidate.slice(0, root.length));
  },
  validName: name => !!name && !/[ .]$/.test(name) && !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !reserved.test(name.split('.')[0]!.trimEnd()),
  sameName,
  workspaceLocationIssue: (value, env = process.env) => workspaceLocationIssueWin32(value, env, windowsPaths.contains),
  managedAgentConfigPaths(kind, env = process.env) {
    const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
    return kind === 'claude'
      ? [path.join(programData, 'ClaudeCode', 'managed-settings.json'), path.join(programData, 'ClaudeCode', 'managed-settings.d')]
      : [path.join(programData, 'codex', 'managed_config.toml'), path.join(programData, 'codex', 'requirements.toml'), path.join(programData, 'codex', 'skills')];
  },
};

let sid: string | undefined;
function owner(): string {
  if (sid) return sid;
  const result = powerShell('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
  const value = result.stdout.trim();
  if (result.status !== 0 || !/^S-1-(?:[0-9]+-)*[0-9]+$/.test(value))
    throw new Error(`Cannot determine Windows user: ${result.stderr.trim()}`);
  return sid = value;
}

export const windowsUser: HostAdapter['user'] = {
  home: (env = process.env) => env === process.env
    ? homedir()
    : env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : '') || homedir(),
  owner,
  // Only ordinary medium-integrity interactive callers may exercise local Run authority.
  isSandboxed() {
    const result = powerShell(`
      $groups = whoami.exe /groups /fo csv /nh | ConvertFrom-Csv -Header Name,Type,SID,Attributes
      if ($LASTEXITCODE -ne 0) { exit 1 }
      if (!($groups.SID -contains 'S-1-16-8192') -and !($groups.SID -contains 'S-1-16-8448')) { exit 2 }`);
    if (result.status === 0) return false;
    if (result.status === 2) return true;
    throw new Error('Cannot determine Windows process integrity level');
  },
  owns(value, policy = {}) {
    const stat = lstatSync(value);
    if (stat.isSymbolicLink() || (policy.directory && !stat.isDirectory())) return false;
    const result = powerShell(`
      $acl=Get-Acl -LiteralPath $env:ALPACAWORK_ACL_PATH
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $env:ALPACAWORK_ACL_OWNER) { exit 2 }
      $raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)
      if ($null -eq $raw.DiscretionaryAcl) { exit 2 }
      $trusted=@($env:ALPACAWORK_ACL_OWNER,'S-1-5-18','S-1-5-32-544')
      foreach ($ace in $raw.DiscretionaryAcl) {
        if (([int]$ace.AceFlags -band 8) -ne 0 -or $ace.AceQualifier -eq 'AccessDenied') { continue }
        if ($ace.AceQualifier -ne 'AccessAllowed') { exit 2 }
        if ($trusted -notcontains $ace.SecurityIdentifier.Value -and ($ace.AccessMask -band [int]$env:ALPACAWORK_ACL_MASK)) { exit 2 }
      }`, { ...process.env, ALPACAWORK_ACL_PATH: value, ALPACAWORK_ACL_OWNER: windowsUser.owner(),
      // Write data, append, write extended attributes/attributes, delete, change permissions, take ownership,
      // and generic access bits. A private file also excludes independent read and execute access.
      ALPACAWORK_ACL_MASK: String(policy.private ? -1 : 0x500d0156) });
    if (result.status === 2) return false;
    if (result.status !== 0) throw new Error(`Cannot inspect the Windows DACL: ${result.stderr.trim()}`);
    return true;
  },
  restrictPrivate: restrictPrivateFileWin32,
  inspectPrivateFile: inspectPrivateFileFdWin32,
};
