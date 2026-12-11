/**
 * Win32 FFI helpers for Windows file/path/user boundaries (private DACL, open-handle path
 * verification, and workspace volume/cloud-sync detection). Never loads DLLs on module import.
 */
import { existsSync, realpathSync } from 'node:fs';
import { win32 as winPath } from 'node:path';
import { check, kernel32, native, windowsError } from './windows-native.js';
import type { Environment, PrivateFileStatus, WorkspaceLocationIssue } from './types.js';

const FILE_TYPE_DISK = 1;
const FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
const FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
const FILE_READ_ATTRIBUTES = 0x00000080;
const FILE_SHARE_ALL = 0x00000007;
const OPEN_EXISTING = 3;
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
const READ_CONTROL = 0x00020000;
const WRITE_DAC = 0x00040000;
const SE_FILE_OBJECT = 1;
const OWNER_SECURITY_INFORMATION = 0x00000001;
const DACL_SECURITY_INFORMATION = 0x00000004;
const PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000;
const SDDL_REVISION_1 = 1;
const AclSizeInformation = 2;
const ACCESS_ALLOWED_ACE_TYPE = 0;
const ACCESS_DENIED_ACE_TYPE = 1;
const INHERIT_ONLY_ACE = 0x08;
const TOKEN_QUERY = 0x0008;
const TokenUser = 1;
const DRIVE_REMOTE = 4;
const INVALID_HANDLE = -1n;

const TRUSTED_SYSTEM_SIDS = new Set([
  'S-1-5-18', // NT AUTHORITY\SYSTEM
  'S-1-5-32-544', // BUILTIN\Administrators
]);

let api: ReturnType<typeof load> | undefined;
function load() {
  const kernel = native('kernel32.dll');
  const advapi = native('advapi32.dll');
  const ntdll = native('ntdll.dll');
  const uv = native(process.execPath);
  return {
    uvHandle: uv.func('intptr_t uv_get_osfhandle(int)'),
    getCurrentProcess: kernel.func('intptr_t __stdcall GetCurrentProcess()'),
    localFree: kernel.func('uintptr_t __stdcall LocalFree(uintptr_t)'),
    lstrlenW: kernel.func('int32_t __stdcall lstrlenW(uintptr_t)'),
    createFile: kernel.func('intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
    getFileType: kernel.func('uint32_t __stdcall GetFileType(intptr_t)'),
    getFileInfo: kernel.func('int32_t __stdcall GetFileInformationByHandle(intptr_t, void *)'),
    getFinalPath: kernel.func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t, void *, uint32_t, uint32_t)'),
    getVolumePath: kernel.func('int32_t __stdcall GetVolumePathNameW(str16, void *, uint32_t)'),
    getVolumeInfo: kernel.func('int32_t __stdcall GetVolumeInformationW(str16, void *, uint32_t, void *, void *, void *, void *, uint32_t)'),
    getDriveType: kernel.func('uint32_t __stdcall GetDriveTypeW(str16)'),
    findFirstFile: kernel.func('intptr_t __stdcall FindFirstFileW(str16, void *)'),
    findClose: kernel.func('int32_t __stdcall FindClose(intptr_t)'),
    openProcessToken: advapi.func('int32_t __stdcall OpenProcessToken(intptr_t, uint32_t, void *)'),
    getTokenInfo: advapi.func('int32_t __stdcall GetTokenInformation(intptr_t, uint32_t, void *, uint32_t, void *)'),
    sidToString: advapi.func('int32_t __stdcall ConvertSidToStringSidW(uintptr_t, void *)'),
    getSecurityInfo: advapi.func('uint32_t __stdcall GetSecurityInfo(intptr_t, uint32_t, uint32_t, void *, void *, void *, void *, void *)'),
    setSecurityInfo: advapi.func('uint32_t __stdcall SetSecurityInfo(intptr_t, uint32_t, uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t)'),
    sddlToSd: advapi.func('int32_t __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, void *, void *)'),
    getSdDacl: advapi.func('int32_t __stdcall GetSecurityDescriptorDacl(uintptr_t, void *, void *, void *)'),
    getAclInfo: advapi.func('int32_t __stdcall GetAclInformation(uintptr_t, void *, uint32_t, uint32_t)'),
    getAce: advapi.func('int32_t __stdcall GetAce(uintptr_t, uint32_t, void *)'),
    copyMemory: ntdll.func('void __stdcall RtlMoveMemory(void *, uintptr_t, size_t)'),
  };
}

function readWideStringAt(win: ReturnType<typeof load>, ptr: bigint): string {
  if (ptr === 0n) return '';
  const cch = win.lstrlenW(ptr);
  if (cch <= 0) return '';
  const bytes = Buffer.alloc(cch * 2);
  win.copyMemory(bytes, ptr, cch * 2);
  return bytes.toString('utf16le');
}

function sidPtrToString(win: ReturnType<typeof load>, sidPtr: bigint): string {
  const out = Buffer.alloc(8);
  if (!win.sidToString(sidPtr, out)) throw windowsError('ConvertSidToStringSidW');
  const strPtr = out.readBigUInt64LE(0);
  try { return readWideStringAt(win, strPtr); }
  finally { if (strPtr !== 0n) win.localFree(strPtr); }
}

let cachedOwnSid: string | undefined;
export function currentUserSidWin32(): string {
  if (cachedOwnSid) return cachedOwnSid;
  const win = api ??= load();
  const tokenOut = Buffer.alloc(8);
  if (!win.openProcessToken(win.getCurrentProcess(), TOKEN_QUERY, tokenOut)) throw windowsError('OpenProcessToken');
  const hToken = tokenOut.readBigInt64LE(0);
  try {
    const lenBuf = Buffer.alloc(4);
    win.getTokenInfo(hToken, TokenUser, null, 0, lenBuf);
    const needed = lenBuf.readUInt32LE(0);
    if (needed === 0) throw windowsError('GetTokenInformation');
    const buf = Buffer.alloc(needed);
    if (!win.getTokenInfo(hToken, TokenUser, buf, needed, lenBuf)) throw windowsError('GetTokenInformation');
    cachedOwnSid = sidPtrToString(win, buf.readBigUInt64LE(0));
    return cachedOwnSid;
  } finally {
    kernel32().close(hToken);
  }
}

/** Apply a protected owner-only DACL (current user + SYSTEM) to an existing regular file. */
export function restrictPrivateFileWin32(path: string): void {
  const win = api ??= load();
  const ownSid = currentUserSidWin32();
  const sddl = `D:P(A;;FA;;;${ownSid})(A;;FA;;;SY)`;
  const sdOut = Buffer.alloc(8);
  if (!win.sddlToSd(sddl, SDDL_REVISION_1, sdOut, null)) {
    throw windowsError('ConvertStringSecurityDescriptorToSecurityDescriptorW');
  }
  const sdPtr = sdOut.readBigUInt64LE(0);
  try {
    const present = Buffer.alloc(4);
    const daclOut = Buffer.alloc(8);
    const defaulted = Buffer.alloc(4);
    if (!win.getSdDacl(sdPtr, present, daclOut, defaulted) || present.readUInt32LE(0) === 0) {
      throw windowsError('GetSecurityDescriptorDacl');
    }
    const daclPtr = daclOut.readBigUInt64LE(0);
    const handle = check(
      win.createFile(winPath.resolve(path), FILE_READ_ATTRIBUTES | READ_CONTROL | WRITE_DAC, FILE_SHARE_ALL, null, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, 0),
      'CreateFileW',
    );
    try {
      const info = Buffer.alloc(52);
      if (!win.getFileInfo(handle, info)) throw windowsError('GetFileInformationByHandle');
      const attrs = info.readUInt32LE(0);
      if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) throw Object.assign(new Error(`Refusing to modify DACL on reparse point: ${path}`), { code: 'ELOOP' });
      if (attrs & FILE_ATTRIBUTE_DIRECTORY) throw Object.assign(new Error(`Refusing to modify file DACL on directory: ${path}`), { code: 'EISDIR' });
      const secInfo = (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) >>> 0;
      const err = win.setSecurityInfo(handle, SE_FILE_OBJECT, secInfo, 0n, 0n, daclPtr, 0n);
      if (err !== 0) throw windowsError('SetSecurityInfo', err);
    } finally {
      kernel32().close(handle);
    }
  } finally {
    if (sdPtr !== 0n) win.localFree(sdPtr);
  }
}

/** Verify an already-open file descriptor is a regular disk file owned by and accessible only to this user. */
export function inspectPrivateFileFdWin32(fd: number): PrivateFileStatus {
  const win = api ??= load();
  const handle = check(win.uvHandle(fd), 'uv_get_osfhandle');
  if (win.getFileType(handle) !== FILE_TYPE_DISK) return 'not_regular_file';
  const info = Buffer.alloc(52);
  if (!win.getFileInfo(handle, info)) return 'not_regular_file';
  const attrs = info.readUInt32LE(0);
  if ((attrs & FILE_ATTRIBUTE_DIRECTORY) !== 0 || (attrs & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
    return 'not_regular_file';
  }
  const ownerOut = Buffer.alloc(8);
  const daclOut = Buffer.alloc(8);
  const sdOut = Buffer.alloc(8);
  const err = win.getSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, ownerOut, null, daclOut, null, sdOut);
  if (err !== 0) throw windowsError('GetSecurityInfo', err);
  const sdPtr = sdOut.readBigUInt64LE(0);
  try {
    const ownerPtr = ownerOut.readBigUInt64LE(0);
    const daclPtr = daclOut.readBigUInt64LE(0);
    if (ownerPtr === 0n) return 'owner';
    const ownSid = currentUserSidWin32();
    if (sidPtrToString(win, ownerPtr) !== ownSid) return 'owner';
    // A NULL DACL grants unrestricted access to Everyone.
    if (daclPtr === 0n) return 'permissions';
    const aclInfo = Buffer.alloc(12);
    if (!win.getAclInfo(daclPtr, aclInfo, 12, AclSizeInformation)) throw windowsError('GetAclInformation');
    const aceCount = aclInfo.readUInt32LE(0);
    const aceOut = Buffer.alloc(8);
    const aceHeader = Buffer.alloc(4);
    for (let i = 0; i < aceCount; i++) {
      if (!win.getAce(daclPtr, i, aceOut)) throw windowsError('GetAce');
      const acePtr = aceOut.readBigUInt64LE(0);
      win.copyMemory(aceHeader, acePtr, 4);
      const aceType = aceHeader.readUInt8(0);
      const aceFlags = aceHeader.readUInt8(1);
      if ((aceFlags & INHERIT_ONLY_ACE) !== 0 || aceType === ACCESS_DENIED_ACE_TYPE) continue;
      if (aceType !== ACCESS_ALLOWED_ACE_TYPE) return 'permissions';
      // ACCESS_ALLOWED_ACE: Header(4) + AccessMask(4) + SidStart(...)
      const trusteeSid = sidPtrToString(win, acePtr + 8n);
      if (trusteeSid !== ownSid && !TRUSTED_SYSTEM_SIDS.has(trusteeSid)) return 'permissions';
    }
    return 'ok';
  } finally {
    if (sdPtr !== 0n) win.localFree(sdPtr);
  }
}

/** Resolve the normalized filesystem path of an open Windows file descriptor. */
export function realPathOfFdWin32(fd: number): string | null {
  const win = api ??= load();
  let handle: number | bigint;
  try { handle = check(win.uvHandle(fd), 'uv_get_osfhandle'); } catch { return null; }
  let capacity = 512;
  for (;;) {
    const buf = Buffer.alloc(capacity * 2);
    const len = win.getFinalPath(handle, buf, capacity, 0);
    if (len === 0) return null;
    if (len < capacity) {
      let result = buf.subarray(0, len * 2).toString('utf16le');
      if (result.startsWith('\\\\?\\UNC\\')) result = '\\\\' + result.slice(8);
      else if (result.startsWith('\\\\?\\')) result = result.slice(4);
      return result.replace(/^[a-z]:/i, drive => drive.toUpperCase());
    }
    if (len > 32768) return null;
    capacity = len + 1;
  }
}

function readNullTerminatedUtf16(buf: Buffer): string {
  const full = buf.toString('utf16le');
  const zero = full.indexOf('\0');
  return zero >= 0 ? full.slice(0, zero) : full;
}

function isCloudReparseFolder(win: ReturnType<typeof load>, target: string): boolean {
  const trimmed = target.replace(/[\\]+$/, '');
  if (!trimmed || /^[a-z]:$/i.test(trimmed)) return false;
  const data = Buffer.alloc(592); // WIN32_FIND_DATAW
  const handle = BigInt(win.findFirstFile(trimmed, data));
  if (handle === INVALID_HANDLE || handle === 0n) return false;
  try {
    const attrs = data.readUInt32LE(0);
    const tag = data.readUInt32LE(36);
    // Windows Cloud Files API (CfApi) tags: IO_REPARSE_TAG_CLOUD (0x9000001A) .. CLOUD_F (0x9000F01A).
    return (attrs & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 && ((tag & 0xffff0fff) >>> 0) === 0x9000001a;
  } finally {
    win.findClose(handle);
  }
}

function nearestExisting(candidate: string): string | null {
  let current = winPath.resolve(candidate);
  for (;;) {
    if (existsSync(current)) {
      try { return realpathSync.native(current); } catch { return current; }
    }
    const parent = winPath.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** Check whether a Windows path is unsuitable for a workspace (UNC/network, cloud-synced, or non-NTFS). */
export function workspaceLocationIssueWin32(
  candidate: string,
  env: Environment,
  contains: (dir: string, target: string) => boolean,
): WorkspaceLocationIssue | null {
  if (/^[/\\]{2}/.test(candidate)) return 'unc';
  const resolved = winPath.resolve(candidate);
  if (/^[/\\]{2}/.test(resolved)) return 'unc';
  const existing = nearestExisting(resolved);
  if (existing && /^[/\\]{2}/.test(existing)) return 'unc';

  const win = api ??= load();
  // Check drive/volume type and filesystem on the nearest existing ancestor (or drive root if absent).
  const probe = existing ?? (winPath.parse(resolved).root || resolved);
  const volumeBuf = Buffer.alloc(520 * 2);
  let volumeRoot: string | null = null;
  if (existing && win.getVolumePath(existing, volumeBuf, 520)) {
    volumeRoot = readNullTerminatedUtf16(volumeBuf);
  } else {
    const parsed = winPath.parse(probe).root;
    if (parsed) volumeRoot = parsed.endsWith('\\') ? parsed : `${parsed}\\`;
  }
  if (volumeRoot) {
    if (win.getDriveType(volumeRoot) === DRIVE_REMOTE) return 'unc';
    const fsBuf = Buffer.alloc(64 * 2);
    if (win.getVolumeInfo(volumeRoot, null, 0, null, null, null, fsBuf, 64)) {
      const fsName = readNullTerminatedUtf16(fsBuf);
      if (fsName && fsName.toUpperCase() !== 'NTFS') return 'unsupported_filesystem';
    }
  }

  // Check cloud-synced folder roots from environment variables (OneDrive, etc.).
  const targets = existing ? [resolved, existing] : [resolved];
  for (const key of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer'] as const) {
    const syncRoot = env[key];
    if (!syncRoot) continue;
    let canonicalRoot = syncRoot;
    try { canonicalRoot = realpathSync.native(syncRoot); } catch { /* use env value */ }
    for (const target of targets) {
      if (contains(syncRoot, target) || contains(canonicalRoot, target)) return 'synced_folder';
    }
  }

  // Walk existing ancestors to detect Cloud Files API (CfApi) reparse points (OneDrive/Dropbox/Google Drive/iCloud).
  if (existing) {
    for (let current = existing; ; current = winPath.dirname(current)) {
      if (isCloudReparseFolder(win, current)) return 'synced_folder';
      const parent = winPath.dirname(current);
      if (parent === current) break;
    }
  }
  return null;
}
