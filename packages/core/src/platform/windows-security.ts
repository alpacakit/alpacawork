import { check, kernel32, native, windowsError, type Handle } from './windows-native.js';
import type { FilePolicy } from './types.js';

let api: ReturnType<typeof load> | undefined;
function load() {
  const security = native('advapi32.dll'), kernel = native('kernel32.dll');
  return {
    self: kernel.func('intptr_t GetCurrentProcess()'),
    openToken: security.func('int OpenProcessToken(intptr_t, uint32_t, void *)'),
    tokenInfo: security.func('int GetTokenInformation(intptr_t, int, void *, uint32_t, void *)'),
    sidText: security.func('int ConvertSidToStringSidW(uintptr_t, void *)'),
    toSid: security.func('int ConvertStringSidToSidW(str16, void *)'),
    descriptor: security.func('int ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, void *, void *)'),
    length: kernel.func('int lstrlenW(uintptr_t)'),
    free: kernel.func('intptr_t LocalFree(uintptr_t)'),
    copy: native('ntdll.dll').func('void RtlMoveMemory(void *, uintptr_t, size_t)'),
    openFile: kernel.func('intptr_t CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
    fileInfo: kernel.func('int GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)'),
    fileSecurity: security.func('uint32_t GetSecurityInfo(intptr_t, int, uint32_t, void *, void *, void *, void *, void *)'),
    aclInfo: security.func('int GetAclInformation(uintptr_t, void *, uint32_t, int)'),
    ace: security.func('int GetAce(uintptr_t, uint32_t, void *)'),
  };
}
function sidText(sid: bigint): string {
  const win = api ??= load(), result = Buffer.alloc(8);
  check(win.sidText(sid, result), 'ConvertSidToStringSidW');
  const pointer = result.readBigUInt64LE();
  try {
    const text = Buffer.alloc(win.length(pointer) * 2);
    win.copy(text, pointer, text.length);
    return text.toString('utf16le');
  } finally { win.free(pointer); }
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
function withToken<T>(process: Handle, use: (token: Handle) => T): T {
  const result = Buffer.alloc(8);
  check((api ??= load()).openToken(process, 8, result), 'OpenProcessToken');
  const token = result.readBigUInt64LE();
  try { return use(token); } finally { kernel32().close(token); }
}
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

export function ownsWindowsFile(path: string, policy: FilePolicy = {}): boolean {
  const win = api ??= load();
  // One handle anchors the file type, owner and DACL, including when the path is replaced.
  const file = check(win.openFile(path, 0x20080, 7, null, 3, 0x02200000, 0), 'CreateFileW (security)');
  try {
    const info = Buffer.alloc(8); // FILE_ATTRIBUTE_TAG_INFO
    check(win.fileInfo(file, 9, info, info.length), 'GetFileInformationByHandleEx');
    const attributes = info.readUInt32LE();
    if ((attributes & 0x400) || (policy.directory && !(attributes & 0x10))) return false;
    const owner = Buffer.alloc(8), dacl = Buffer.alloc(8), descriptor = Buffer.alloc(8);
    const error = win.fileSecurity(file, 1, 5, owner, null, dacl, null, descriptor);
    if (error) throw windowsError('GetSecurityInfo', error);
    try {
      const expected = currentUserSid(), ownerPtr = owner.readBigUInt64LE(), acl = dacl.readBigUInt64LE();
      if (!ownerPtr || !acl || sidText(ownerPtr) !== expected) return false;
      const trusted = new Set([expected, 'S-1-5-18', 'S-1-5-32-544']);
      const aclInfo = Buffer.alloc(12), entry = Buffer.alloc(8), header = Buffer.alloc(8);
      check(win.aclInfo(acl, aclInfo, aclInfo.length, 2), 'GetAclInformation');
      for (let index = 0; index < aclInfo.readUInt32LE(); index++) {
        check(win.ace(acl, index, entry), 'GetAce');
        const pointer = entry.readBigUInt64LE();
        win.copy(header, pointer, header.length);
        const kind = header[0]!, flags = header[1]!;
        if (flags & 8 || kind === 1 || kind === 6 || kind === 10 || kind === 12) continue;
        if (kind !== 0) return false;
        // A private file also excludes unrelated read and execute permission.
        const mask = policy.private ? 0xffffffff : 0x500d0156;
        if ((header.readUInt32LE(4) & mask) && !trusted.has(sidText(pointer + 8n))) return false;
      }
      return true;
    } finally { win.free(descriptor.readBigUInt64LE()); }
  } finally { kernel32().close(file); }
}
