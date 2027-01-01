import { mkdirSync } from 'node:fs';
import { hasCode } from '../errors.js';
import { win32 as winPath } from 'node:path';
import { check, kernel32, native, windowsError, type Handle } from './windows-native.js';
import type { FilePolicy, PrivateFileStatus } from './types.js';

let api: ReturnType<typeof load> | undefined;
function load() {
  const security = native('advapi32.dll'), kernel = native('kernel32.dll'), uv = native(process.execPath);
  return {
    uvHandle: uv.func('intptr_t uv_get_osfhandle(int)'),
    self: kernel.func('intptr_t GetCurrentProcess()'),
    openToken: security.func('int OpenProcessToken(intptr_t, uint32_t, void *)'),
    tokenInfo: security.func('int GetTokenInformation(intptr_t, int, void *, uint32_t, void *)'),
    sidText: security.func('int ConvertSidToStringSidW(uintptr_t, void *)'),
    toSid: security.func('int ConvertStringSidToSidW(str16, void *)'),
    descriptor: security.func('int ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, void *, void *)'),
    sdDacl: security.func('int GetSecurityDescriptorDacl(uintptr_t, void *, void *, void *)'),
    length: kernel.func('int lstrlenW(uintptr_t)'),
    free: kernel.func('intptr_t LocalFree(uintptr_t)'),
    copy: native('ntdll.dll').func('void RtlMoveMemory(void *, uintptr_t, size_t)'),
    createDirectory: kernel.func('int CreateDirectoryW(str16, void *)'),
    openFile: kernel.func('intptr_t CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
    fileType: kernel.func('uint32_t GetFileType(intptr_t)'),
    fileInfo: kernel.func('int GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)'),
    fileSecurity: security.func('uint32_t GetSecurityInfo(intptr_t, int, uint32_t, void *, void *, void *, void *, void *)'),
    setFileSecurity: security.func('uint32_t SetSecurityInfo(intptr_t, int, uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t)'),
    aclInfo: security.func('int GetAclInformation(uintptr_t, void *, uint32_t, int)'),
    ace: security.func('int GetAce(uintptr_t, uint32_t, void *)'),
  };
}
/** The NUL-terminated UTF-16 text at `pointer`. */
export function wideText(pointer: bigint): string {
  const win = api ??= load(), text = Buffer.alloc(win.length(pointer) * 2);
  win.copy(text, pointer, text.length);
  return text.toString('utf16le');
}
function sidText(sid: bigint): string {
  const win = api ??= load(), result = Buffer.alloc(8);
  check(win.sidText(sid, result), 'ConvertSidToStringSidW');
  const pointer = result.readBigUInt64LE();
  try { return wideText(pointer); } finally { win.free(pointer); }
}
function tokenInfo(token: Handle, kind: number): Buffer {
  const win = api ??= load(), length = Buffer.alloc(4);
  win.tokenInfo(token, kind, null, 0, length);
  const size = length.readUInt32LE();
  if (!size) throw windowsError('GetTokenInformation');
  const result = Buffer.alloc(size);
  check(win.tokenInfo(token, kind, result, size, length), 'GetTokenInformation');
  return result;
}
function withToken<T>(process: Handle, use: (token: Handle) => T, access = 8): T {
  const result = Buffer.alloc(8);
  check((api ??= load()).openToken(process, access, result), 'OpenProcessToken');
  const token = result.readBigUInt64LE();
  try { return use(token); } finally { kernel32().close(token); }
}
export const currentProcessToken = <T>(access: number, use: (token: Handle) => T): T =>
  withToken((api ??= load()).self(), use, access);
export function processOwner(process: Handle): string {
  return withToken(process, token => sidText(tokenInfo(token, 1).readBigUInt64LE()));
}
let own: string | undefined;
export const currentUserSid = () => own ??= processOwner((api ??= load()).self());

export function currentToken() {
  return withToken((api ??= load()).self(), token => {
    const label = sidText(tokenInfo(token, 25).readBigUInt64LE());
    const integrity = Number(/^S-1-16-(\d+)$/.exec(label)?.[1]);
    if (!Number.isSafeInteger(integrity)) throw new Error('Invalid Windows token integrity SID');
    return { elevated: tokenInfo(token, 20).readUInt32LE() !== 0,
      appContainer: tokenInfo(token, 29).readUInt32LE() !== 0, integrity };
  });
}

/** SECURITY_ATTRIBUTES restricted to the current SID, with no inheritable handle. */
export function withUserSecurity<T>(use: (sid: bigint, attributes: Buffer) => T): T {
  const win = api ??= load(), sid = currentUserSid();
  const sidOut = Buffer.alloc(8), descriptorOut = Buffer.alloc(8);
  check(win.toSid(sid, sidOut), 'ConvertStringSidToSidW');
  const sidPtr = sidOut.readBigUInt64LE();
  try {
    check(win.descriptor(`D:P(A;;GA;;;${sid})`, 1, descriptorOut, null), 'ConvertStringSecurityDescriptorToSecurityDescriptorW');
    const descriptor = descriptorOut.readBigUInt64LE();
    try {
      const attributes = Buffer.alloc(24);
      attributes.writeUInt32LE(attributes.length);
      attributes.writeBigUInt64LE(descriptor, 8);
      return use(sidPtr, attributes);
    } finally { win.free(descriptor); }
  } finally { win.free(sidPtr); }
}

function inspectHandleSecurity(file: Handle, policy: FilePolicy): 'ok' | 'owner' | 'permissions' {
  const win = api ??= load();
  const owner = Buffer.alloc(8), dacl = Buffer.alloc(8), descriptor = Buffer.alloc(8);
  const error = win.fileSecurity(file, 1, 5, owner, null, dacl, null, descriptor);
  if (error) throw windowsError('GetSecurityInfo', error);
  try {
    const expected = currentUserSid(), ownerPtr = owner.readBigUInt64LE(), acl = dacl.readBigUInt64LE();
    if (!ownerPtr || sidText(ownerPtr) !== expected) return 'owner';
    if (!acl) return 'permissions';
    const trusted = new Set([expected, 'S-1-5-18', 'S-1-5-32-544']);
    const aclInfo = Buffer.alloc(12), entry = Buffer.alloc(8), header = Buffer.alloc(8);
    check(win.aclInfo(acl, aclInfo, aclInfo.length, 2), 'GetAclInformation');
    for (let index = 0; index < aclInfo.readUInt32LE(); index++) {
      check(win.ace(acl, index, entry), 'GetAce');
      const pointer = entry.readBigUInt64LE();
      win.copy(header, pointer, header.length);
      const kind = header[0]!, flags = header[1]!;
      if (flags & 8 || kind === 1 || kind === 6 || kind === 10 || kind === 12) continue;
      if (kind !== 0) return 'permissions';
      // A private file also excludes unrelated read and execute permission.
      const mask = policy.private ? 0xffffffff : 0x500d0156;
      if ((header.readUInt32LE(4) & mask) && !trusted.has(sidText(pointer + 8n))) return 'permissions';
    }
    return 'ok';
  } finally { win.free(descriptor.readBigUInt64LE()); }
}

export function ownsWindowsFile(path: string, policy: FilePolicy = {}): boolean {
  const win = api ??= load();
  // One handle anchors the file type, owner and DACL, including when the path is replaced.
  const file = check(win.openFile(winPath.toNamespacedPath(path), 0x20080, 7, null, 3, 0x02200000, 0), 'CreateFileW (security)');
  try {
    const info = Buffer.alloc(8); // FILE_ATTRIBUTE_TAG_INFO
    check(win.fileInfo(file, 9, info, info.length), 'GetFileInformationByHandleEx');
    const attributes = info.readUInt32LE();
    if ((attributes & 0x400) || (policy.directory && !(attributes & 0x10))) return false;
    return inspectHandleSecurity(file, policy) === 'ok';
  } finally { kernel32().close(file); }
}

function privateDacl(sid: string, directory: boolean): string {
  const inherit = directory ? 'OICI' : '';
  return `D:P(A;${inherit};FA;;;${sid})(A;${inherit};FA;;;SY)`;
}

function withDescriptor<T>(sddl: string, use: (descriptor: bigint) => T): T {
  const win = api ??= load(), result = Buffer.alloc(8);
  check(win.descriptor(sddl, 1, result, null), 'ConvertStringSecurityDescriptorToSecurityDescriptorW');
  const descriptor = result.readBigUInt64LE();
  try { return use(descriptor); } finally { win.free(descriptor); }
}

export function createPrivateDirectory(path: string): void {
  mkdirSync(winPath.dirname(path), { recursive: true });
  const win = api ??= load(), sid = currentUserSid();
  // Elevated accounts can have Administrators as their default owner.
  withDescriptor(`O:${sid}${privateDacl(sid, true)}`, descriptor => {
    const attributes = Buffer.alloc(24);
    attributes.writeUInt32LE(attributes.length);
    attributes.writeBigUInt64LE(descriptor, 8);
    if (!win.createDirectory(winPath.toNamespacedPath(path), attributes)) {
      const error = windowsError('CreateDirectoryW');
      if (!hasCode(error, 'EEXIST')) throw error;
    }
  });
}

/** Apply a protected owner-only DACL (current user + SYSTEM) to an existing regular file or directory. */
export function restrictPrivateFile(path: string, policy: Pick<FilePolicy, 'directory'> = {}): void {
  const win = api ??= load(), sid = currentUserSid();
  const directory = policy.directory === true;
  withDescriptor(privateDacl(sid, directory), descriptor => {
    const present = Buffer.alloc(4), daclOut = Buffer.alloc(8), defaulted = Buffer.alloc(4);
    if (!win.sdDacl(descriptor, present, daclOut, defaulted) || present.readUInt32LE() === 0) {
      throw windowsError('GetSecurityDescriptorDacl');
    }
    const file = check(win.openFile(winPath.toNamespacedPath(path), 0x60080, 7, null, 3, 0x02200000, 0), 'CreateFileW (DACL)');
    try {
      const info = Buffer.alloc(8); // FILE_ATTRIBUTE_TAG_INFO
      check(win.fileInfo(file, 9, info, info.length), 'GetFileInformationByHandleEx');
      const attributes = info.readUInt32LE();
      if (attributes & 0x400) throw Object.assign(new Error(`Refusing to modify DACL on reparse point: ${path}`), { code: 'ELOOP' });
      const isDir = (attributes & 0x10) !== 0;
      if (directory && !isDir) throw Object.assign(new Error(`Expected a directory for directory DACL: ${path}`), { code: 'ENOTDIR' });
      if (!directory && isDir) throw Object.assign(new Error(`Refusing to modify file DACL on directory: ${path}`), { code: 'EISDIR' });
      if (directory && inspectHandleSecurity(file, {}) === 'owner')
        throw Object.assign(new Error(`The current user does not own the directory: ${path}`), { code: 'EACCES' });
      const error = win.setFileSecurity(file, 1, 0x80000004, 0n, 0n, daclOut.readBigUInt64LE(), 0n);
      if (error) throw windowsError('SetSecurityInfo', error);
    } finally { kernel32().close(file); }
  });
}

/** Verify an already-open file descriptor is a regular disk file owned by and accessible only to this user. */
export function inspectPrivateFileFd(fd: number): PrivateFileStatus {
  const win = api ??= load();
  const handle = check(win.uvHandle(fd), 'uv_get_osfhandle');
  if (win.fileType(handle) !== 1) return 'not_regular_file';
  const info = Buffer.alloc(8); // FILE_ATTRIBUTE_TAG_INFO
  if (!win.fileInfo(handle, 9, info, info.length)) return 'not_regular_file';
  const attributes = info.readUInt32LE();
  if ((attributes & 0x10) || (attributes & 0x400)) return 'not_regular_file';
  return inspectHandleSecurity(handle, { private: true });
}
