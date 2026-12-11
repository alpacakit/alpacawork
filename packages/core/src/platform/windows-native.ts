/**
 * Lazy-loaded Win32 FFI bindings (`kernel32`, `advapi32`, `ntdll`, and `node.exe!uv_get_osfhandle`) via koffi.
 * Never loads any DLL at module import time so this module can be safely imported on Linux/macOS.
 */
import { createRequire } from 'node:module';
import type { PrivateFileStatus } from './types.js';

type Handle = number | bigint;

export const INVALID_HANDLE = 0xffffffffffffffffn;
export const FILE_TYPE_DISK = 1;
export const FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
export const FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
export const FILE_READ_ATTRIBUTES = 0x00000080;
export const FILE_SHARE_ALL = 0x00000007;
export const OPEN_EXISTING = 3;
export const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;

export const LOCKFILE_FAIL_IMMEDIATELY = 0x00000001;
export const LOCKFILE_EXCLUSIVE_LOCK = 0x00000002;

export const ERROR_FILE_NOT_FOUND = 2;
export const ERROR_PATH_NOT_FOUND = 3;
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_INVALID_HANDLE = 6;
export const ERROR_NO_MORE_FILES = 18;
export const ERROR_LOCK_VIOLATION = 33;
export const ERROR_INVALID_PARAMETER = 87;
export const ERROR_NOT_LOCKED = 158;
export const ERROR_MORE_DATA = 234;

export const JOB_OBJECT_ALL_ACCESS = 0x001f001f;
export const JOB_OBJECT_QUERY = 0x0004;
export const JOB_OBJECT_TERMINATE = 0x0008;
export const JobObjectBasicProcessIdList = 3;
export const JobObjectExtendedLimitInformation = 9;
export const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

export const PROCESS_TERMINATE = 0x0001;
export const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
export const STILL_ACTIVE = 259;

const TOKEN_QUERY = 0x0008;
const TokenUser = 1;
const TokenElevation = 20;
const TokenIntegrityLevel = 25;
const TokenIsAppContainer = 29;
const SECURITY_MANDATORY_MEDIUM_RID = 0x2000;

const SE_FILE_OBJECT = 1;
const OWNER_SECURITY_INFORMATION = 0x00000001;
const DACL_SECURITY_INFORMATION = 0x00000004;
const PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000;
const READ_CONTROL = 0x00020000;
const WRITE_DAC = 0x00040000;
const SDDL_REVISION_1 = 1;
const AclSizeInformation = 2;
const ACCESS_ALLOWED_ACE_TYPE = 0;

const HKEY_LOCAL_MACHINE = 0x80000002n;
const RRF_RT_REG_DWORD = 0x00000010;
const ProcessCommandLineInformation = 60;
const SystemTimeOfDayInformation = 3;

const ALLOWED_SYSTEM_SIDS = new Set([
  'S-1-5-18',     // NT AUTHORITY\SYSTEM
  'S-1-5-32-544', // BUILTIN\Administrators
]);

interface Win32Api {
  GetLastError(): number;
  GetCurrentProcess(): Handle;
  GetCurrentProcessId(): number;
  CloseHandle(handle: Handle): number;
  LocalFree(handle: Handle): Handle;
  lstrlenW(ptr: Handle): number;
  ProcessIdToSessionId(pid: number, sessionOut: Buffer): number;
  CreateFileW(path: string, access: number, share: number, sec: null, disp: number, flags: number, tmpl: Handle): Handle;
  LockFileEx(hFile: Handle, flags: number, reserved: number, lenLow: number, lenHigh: number, overlapped: Buffer): number;
  UnlockFileEx(hFile: Handle, reserved: number, lenLow: number, lenHigh: number, overlapped: Buffer): number;
  GetFileType(hFile: Handle): number;
  GetFileInformationByHandle(hFile: Handle, info: Buffer): number;
  CreateJobObjectW(sec: null, name: string): Handle;
  OpenJobObjectW(access: number, inherit: number, name: string): Handle;
  SetInformationJobObject(hJob: Handle, cls: number, info: Buffer, len: number): number;
  QueryInformationJobObject(hJob: Handle, cls: number, info: Buffer, len: number, retLen: Buffer): number;
  AssignProcessToJobObject(hJob: Handle, hProc: Handle): number;
  TerminateJobObject(hJob: Handle, exitCode: number): number;
  OpenProcess(access: number, inherit: number, pid: number): Handle;
  TerminateProcess(hProc: Handle, exitCode: number): number;
  GetExitCodeProcess(hProc: Handle, code: Buffer): number;
  GetProcessTimes(hProc: Handle, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer): number;
  CreateToolhelp32Snapshot(flags: number, pid: number): Handle;
  Process32FirstW(snap: Handle, entry: Buffer): number;
  Process32NextW(snap: Handle, entry: Buffer): number;
  CreateEventW(sec: null, manualReset: number, initialState: number, name: string): Handle;
  OpenEventW(access: number, inherit: number, name: string): Handle;
  SetEvent(hEvent: Handle): number;
  WaitForSingleObject(hHandle: Handle, timeoutMs: number): number;
  IsProcessInJob(hProc: Handle, hJob: Handle, result: Buffer): number;
  uv_get_osfhandle(fd: number): Handle;
  OpenProcessToken(hProc: Handle, access: number, out: Buffer): number;
  GetTokenInformation(hToken: Handle, cls: number, buf: Buffer | null, len: number, retLen: Buffer): number;
  ConvertSidToStringSidW(sid: Handle, out: Buffer): number;
  GetSidSubAuthorityCount(sid: Handle): Handle;
  GetSidSubAuthority(sid: Handle, subAuth: number): Handle;
  LookupAccountSidW(
    system: null, sid: Handle, name: Buffer, cchName: Buffer, domain: Buffer, cchDomain: Buffer, use: Buffer,
  ): number;
  GetSecurityInfo(
    handle: Handle, objType: number, secInfo: number,
    ownerOut: Buffer | null, groupOut: Buffer | null, daclOut: Buffer | null, saclOut: Buffer | null, sdOut: Buffer,
  ): number;
  SetSecurityInfo(
    handle: Handle, objType: number, secInfo: number,
    owner: Handle, group: Handle, dacl: Handle, sacl: Handle,
  ): number;
  ConvertStringSecurityDescriptorToSecurityDescriptorW(
    sddl: string, revision: number, sdOut: Buffer, sdSizeOut: null,
  ): number;
  GetSecurityDescriptorDacl(
    sd: Handle, daclPresent: Buffer, daclOut: Buffer, daclDefaulted: Buffer,
  ): number;
  GetAclInformation(acl: Handle, info: Buffer, len: number, cls: number): number;
  GetAce(acl: Handle, index: number, aceOut: Buffer): number;
  RegGetValueW(hkey: Handle, subKey: string, value: string, flags: number, typeOut: null, dataOut: Buffer, cbData: Buffer): number;
  NtQueryInformationProcess(hProc: Handle, cls: number, buf: Buffer, len: number, retLen: Buffer): number;
  NtQuerySystemInformation(cls: number, buf: Buffer, len: number, retLen: Buffer): number;
  RtlMoveMemory(dst: Buffer, src: Handle, len: number): void;
}

let cachedApi: Win32Api | undefined;

function loadApi(): Win32Api {
  if (cachedApi) return cachedApi;
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const ntdll = koffi.load('ntdll.dll');
  const self = koffi.load(null);
  cachedApi = {
    GetLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
    GetCurrentProcess: kernel32.func('uintptr_t __stdcall GetCurrentProcess()'),
    GetCurrentProcessId: kernel32.func('uint32_t __stdcall GetCurrentProcessId()'),
    CloseHandle: kernel32.func('int32_t __stdcall CloseHandle(uintptr_t handle)'),
    LocalFree: kernel32.func('uintptr_t __stdcall LocalFree(uintptr_t handle)'),
    lstrlenW: kernel32.func('int32_t __stdcall lstrlenW(uintptr_t ptr)'),
    ProcessIdToSessionId: kernel32.func('int32_t __stdcall ProcessIdToSessionId(uint32_t pid, void *sessionOut)'),
    CreateFileW: kernel32.func('uintptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *sec, uint32_t disp, uint32_t flags, uintptr_t tmpl)'),
    LockFileEx: kernel32.func('int32_t __stdcall LockFileEx(uintptr_t hFile, uint32_t flags, uint32_t reserved, uint32_t lenLow, uint32_t lenHigh, void *overlapped)'),
    UnlockFileEx: kernel32.func('int32_t __stdcall UnlockFileEx(uintptr_t hFile, uint32_t reserved, uint32_t lenLow, uint32_t lenHigh, void *overlapped)'),
    GetFileType: kernel32.func('uint32_t __stdcall GetFileType(uintptr_t hFile)'),
    GetFileInformationByHandle: kernel32.func('int32_t __stdcall GetFileInformationByHandle(uintptr_t hFile, void *info)'),
    CreateJobObjectW: kernel32.func('uintptr_t __stdcall CreateJobObjectW(void *sec, str16 name)'),
    OpenJobObjectW: kernel32.func('uintptr_t __stdcall OpenJobObjectW(uint32_t access, int32_t inherit, str16 name)'),
    SetInformationJobObject: kernel32.func('int32_t __stdcall SetInformationJobObject(uintptr_t hJob, int32_t cls, void *info, uint32_t len)'),
    QueryInformationJobObject: kernel32.func('int32_t __stdcall QueryInformationJobObject(uintptr_t hJob, int32_t cls, void *info, uint32_t len, void *retLen)'),
    AssignProcessToJobObject: kernel32.func('int32_t __stdcall AssignProcessToJobObject(uintptr_t hJob, uintptr_t hProc)'),
    TerminateJobObject: kernel32.func('int32_t __stdcall TerminateJobObject(uintptr_t hJob, uint32_t exitCode)'),
    OpenProcess: kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t access, int32_t inherit, uint32_t pid)'),
    TerminateProcess: kernel32.func('int32_t __stdcall TerminateProcess(uintptr_t hProc, uint32_t exitCode)'),
    GetExitCodeProcess: kernel32.func('int32_t __stdcall GetExitCodeProcess(uintptr_t hProc, void *code)'),
    GetProcessTimes: kernel32.func('int32_t __stdcall GetProcessTimes(uintptr_t hProc, void *creation, void *exit, void *kernel, void *user)'),
    CreateToolhelp32Snapshot: kernel32.func('uintptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)'),
    Process32FirstW: kernel32.func('int32_t __stdcall Process32FirstW(uintptr_t snap, void *entry)'),
    Process32NextW: kernel32.func('int32_t __stdcall Process32NextW(uintptr_t snap, void *entry)'),
    CreateEventW: kernel32.func('uintptr_t __stdcall CreateEventW(void *sec, int32_t manualReset, int32_t initialState, str16 name)'),
    OpenEventW: kernel32.func('uintptr_t __stdcall OpenEventW(uint32_t access, int32_t inherit, str16 name)'),
    SetEvent: kernel32.func('int32_t __stdcall SetEvent(uintptr_t hEvent)'),
    WaitForSingleObject: kernel32.func('uint32_t __stdcall WaitForSingleObject(uintptr_t hHandle, uint32_t timeoutMs)'),
    IsProcessInJob: kernel32.func('int32_t __stdcall IsProcessInJob(uintptr_t hProc, uintptr_t hJob, void *result)'),
    uv_get_osfhandle: self.func('intptr_t uv_get_osfhandle(int fd)'),
    OpenProcessToken: advapi32.func('int32_t __stdcall OpenProcessToken(uintptr_t hProc, uint32_t access, void *out)'),
    GetTokenInformation: advapi32.func('int32_t __stdcall GetTokenInformation(uintptr_t hToken, uint32_t cls, void *buf, uint32_t len, void *retLen)'),
    ConvertSidToStringSidW: advapi32.func('int32_t __stdcall ConvertSidToStringSidW(uintptr_t sid, void *out)'),
    GetSidSubAuthorityCount: advapi32.func('uintptr_t __stdcall GetSidSubAuthorityCount(uintptr_t sid)'),
    GetSidSubAuthority: advapi32.func('uintptr_t __stdcall GetSidSubAuthority(uintptr_t sid, uint32_t subAuth)'),
    LookupAccountSidW: advapi32.func('int32_t __stdcall LookupAccountSidW(void *sys, uintptr_t sid, void *name, void *cchName, void *domain, void *cchDomain, void *use)'),
    GetSecurityInfo: advapi32.func('uint32_t __stdcall GetSecurityInfo(uintptr_t handle, uint32_t objType, uint32_t secInfo, void *ownerOut, void *groupOut, void *daclOut, void *saclOut, void *sdOut)'),
    SetSecurityInfo: advapi32.func('uint32_t __stdcall SetSecurityInfo(uintptr_t handle, uint32_t objType, uint32_t secInfo, uintptr_t owner, uintptr_t group, uintptr_t dacl, uintptr_t sacl)'),
    ConvertStringSecurityDescriptorToSecurityDescriptorW: advapi32.func('int32_t __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16 sddl, uint32_t revision, void *sdOut, void *sdSizeOut)'),
    GetSecurityDescriptorDacl: advapi32.func('int32_t __stdcall GetSecurityDescriptorDacl(uintptr_t sd, void *daclPresent, void *daclOut, void *daclDefaulted)'),
    GetAclInformation: advapi32.func('int32_t __stdcall GetAclInformation(uintptr_t acl, void *info, uint32_t len, uint32_t cls)'),
    GetAce: advapi32.func('int32_t __stdcall GetAce(uintptr_t acl, uint32_t index, void *aceOut)'),
    RegGetValueW: advapi32.func('int32_t __stdcall RegGetValueW(uintptr_t hkey, str16 subKey, str16 value, uint32_t flags, void *typeOut, void *dataOut, void *cbData)'),
    NtQueryInformationProcess: ntdll.func('int32_t __stdcall NtQueryInformationProcess(uintptr_t hProc, uint32_t cls, void *buf, uint32_t len, void *retLen)'),
    NtQuerySystemInformation: ntdll.func('int32_t __stdcall NtQuerySystemInformation(uint32_t cls, void *buf, uint32_t len, void *retLen)'),
    RtlMoveMemory: ntdll.func('void __stdcall RtlMoveMemory(void *dst, uintptr_t src, size_t len)'),
  };
  return cachedApi;
}

export function isInvalidHandle(handle: Handle): boolean {
  const value = BigInt(handle);
  return value === 0n || value === INVALID_HANDLE || value === -1n;
}

export function win32Error(operation: string, code: number): NodeJS.ErrnoException {
  const posixCode =
    code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND ? 'ENOENT'
      : code === ERROR_ACCESS_DENIED ? 'EACCES'
        : code === ERROR_INVALID_HANDLE ? 'EBADF'
          : code === ERROR_LOCK_VIOLATION ? 'EAGAIN'
            : `WIN32_${code}`;
  return Object.assign(new Error(`${operation}: Windows error ${code}`), { code: posixCode, errno: -code, syscall: operation });
}

function readWideStringAt(api: Win32Api, ptr: bigint): string {
  if (ptr === 0n) return '';
  const cch = api.lstrlenW(ptr);
  if (cch <= 0) return '';
  const bytes = Buffer.alloc(cch * 2);
  api.RtlMoveMemory(bytes, ptr, cch * 2);
  return bytes.toString('utf16le');
}

function sidToString(api: Win32Api, sidPtr: bigint): string {
  const out = Buffer.alloc(8);
  if (!api.ConvertSidToStringSidW(sidPtr, out)) {
    throw win32Error('ConvertSidToStringSidW', api.GetLastError());
  }
  const strPtr = out.readBigUInt64LE(0);
  try {
    return readWideStringAt(api, strPtr);
  } finally {
    if (strPtr !== 0n) api.LocalFree(strPtr);
  }
}

export function getOsfHandle(fd: number): bigint {
  const api = loadApi();
  const handle = BigInt(api.uv_get_osfhandle(fd));
  if (handle === -1n || handle === INVALID_HANDLE || handle === 0n) {
    throw Object.assign(new Error(`uv_get_osfhandle(${fd}): invalid descriptor`), { code: 'EBADF', syscall: 'uv_get_osfhandle' });
  }
  return handle;
}

function makeOverlapped(offset: number): Buffer {
  // OVERLAPPED on x64 is 32 bytes: Internal(8), InternalHigh(8), Offset(4), OffsetHigh(4), hEvent(8).
  const buf = Buffer.alloc(32);
  buf.writeUInt32LE(offset >>> 0, 16);
  buf.writeUInt32LE(0, 20);
  return buf;
}

export function lockFileRange(fd: number, offset: number, length: number, exclusive: boolean): boolean {
  const api = loadApi();
  const handle = getOsfHandle(fd);
  const flags = LOCKFILE_FAIL_IMMEDIATELY | (exclusive ? LOCKFILE_EXCLUSIVE_LOCK : 0);
  const overlapped = makeOverlapped(offset);
  if (api.LockFileEx(handle, flags, 0, length, 0, overlapped)) return true;
  const code = api.GetLastError();
  if (code === ERROR_LOCK_VIOLATION) return false;
  throw win32Error('LockFileEx', code);
}

export function unlockFileRange(fd: number, offset: number, length: number, ignoreNotLocked = false): boolean {
  const api = loadApi();
  const handle = getOsfHandle(fd);
  const overlapped = makeOverlapped(offset);
  if (api.UnlockFileEx(handle, 0, length, 0, overlapped)) return true;
  const code = api.GetLastError();
  if (ignoreNotLocked && code === ERROR_NOT_LOCKED) return false;
  throw win32Error('UnlockFileEx', code);
}

export type HandleFileInfo = {
  attributes: number;
  volumeSerial: number;
  indexHigh: number;
  indexLow: number;
  fileType: number;
};

export function readHandleFileInfo(handle: bigint): HandleFileInfo {
  const api = loadApi();
  const fileType = api.GetFileType(handle);
  const info = Buffer.alloc(52);
  if (!api.GetFileInformationByHandle(handle, info)) {
    throw win32Error('GetFileInformationByHandle', api.GetLastError());
  }
  return {
    attributes: info.readUInt32LE(0),
    volumeSerial: info.readUInt32LE(28),
    indexHigh: info.readUInt32LE(44),
    indexLow: info.readUInt32LE(48),
    fileType,
  };
}

const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;

export function probeNoFollowFile(path: string): HandleFileInfo {
  const api = loadApi();
  // FILE_FLAG_BACKUP_SEMANTICS is required by Win32 CreateFileW to open directories and NTFS junctions
  // with FILE_READ_ATTRIBUTES so we can inspect FILE_ATTRIBUTE_REPARSE_POINT without following them.
  const handle = api.CreateFileW(
    path,
    FILE_READ_ATTRIBUTES,
    FILE_SHARE_ALL,
    null,
    OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
    0n,
  );
  if (isInvalidHandle(handle)) {
    throw win32Error(`CreateFileW(${path})`, api.GetLastError());
  }
  try {
    return readHandleFileInfo(BigInt(handle));
  } finally {
    api.CloseHandle(handle);
  }
}

function queryTokenBuffer(api: Win32Api, hToken: bigint, infoClass: number): Buffer {
  const lenBuf = Buffer.alloc(4);
  api.GetTokenInformation(hToken, infoClass, null, 0, lenBuf);
  const needed = lenBuf.readUInt32LE(0);
  if (needed === 0) throw win32Error(`GetTokenInformation(${infoClass})`, api.GetLastError());
  const buf = Buffer.alloc(needed);
  if (!api.GetTokenInformation(hToken, infoClass, buf, needed, lenBuf)) {
    throw win32Error(`GetTokenInformation(${infoClass})`, api.GetLastError());
  }
  return buf;
}

function openProcessTokenHandle(api: Win32Api, hProc: Handle): bigint {
  const out = Buffer.alloc(8);
  if (!api.OpenProcessToken(hProc, TOKEN_QUERY, out)) {
    throw win32Error('OpenProcessToken', api.GetLastError());
  }
  return out.readBigUInt64LE(0);
}

let cachedOwnSid: string | undefined;

export function currentUserSid(): string {
  if (cachedOwnSid) return cachedOwnSid;
  const api = loadApi();
  const hToken = openProcessTokenHandle(api, api.GetCurrentProcess());
  try {
    const buf = queryTokenBuffer(api, hToken, TokenUser);
    const sidPtr = buf.readBigUInt64LE(0);
    cachedOwnSid = sidToString(api, sidPtr);
    return cachedOwnSid;
  } finally {
    api.CloseHandle(hToken);
  }
}

export function currentUserAccount(): string {
  const api = loadApi();
  const hToken = openProcessTokenHandle(api, api.GetCurrentProcess());
  try {
    const buf = queryTokenBuffer(api, hToken, TokenUser);
    const sidPtr = buf.readBigUInt64LE(0);
    const nameBuf = Buffer.alloc(512);
    const cchName = Buffer.alloc(4);
    cchName.writeUInt32LE(256, 0);
    const domainBuf = Buffer.alloc(512);
    const cchDomain = Buffer.alloc(4);
    cchDomain.writeUInt32LE(256, 0);
    const useBuf = Buffer.alloc(4);
    if (!api.LookupAccountSidW(null, sidPtr, nameBuf, cchName, domainBuf, cchDomain, useBuf)) {
      return currentUserSid();
    }
    const name = nameBuf.subarray(0, cchName.readUInt32LE(0) * 2).toString('utf16le');
    const domain = domainBuf.subarray(0, cchDomain.readUInt32LE(0) * 2).toString('utf16le');
    return domain ? `${domain}\\${name}` : name;
  } finally {
    api.CloseHandle(hToken);
  }
}

export function isCurrentTokenElevated(): boolean {
  const api = loadApi();
  const hToken = openProcessTokenHandle(api, api.GetCurrentProcess());
  try {
    const buf = Buffer.alloc(4);
    const ret = Buffer.alloc(4);
    if (!api.GetTokenInformation(hToken, TokenElevation, buf, 4, ret)) {
      throw win32Error('GetTokenInformation(TokenElevation)', api.GetLastError());
    }
    return buf.readUInt32LE(0) !== 0;
  } finally {
    api.CloseHandle(hToken);
  }
}

export function isCurrentTokenSandboxed(): boolean {
  const api = loadApi();
  const hToken = openProcessTokenHandle(api, api.GetCurrentProcess());
  try {
    const appContainer = Buffer.alloc(4);
    const ret = Buffer.alloc(4);
    if (api.GetTokenInformation(hToken, TokenIsAppContainer, appContainer, 4, ret) && appContainer.readUInt32LE(0) !== 0) {
      return true;
    }
    const labelBuf = queryTokenBuffer(api, hToken, TokenIntegrityLevel);
    const sidPtr = labelBuf.readBigUInt64LE(0);
    const countPtr = BigInt(api.GetSidSubAuthorityCount(sidPtr));
    if (countPtr === 0n) throw new Error('Cannot read token integrity level count');
    const countByte = Buffer.alloc(1);
    api.RtlMoveMemory(countByte, countPtr, 1);
    const count = countByte.readUInt8(0);
    if (count === 0) throw new Error('Empty token integrity level SID');
    const ridPtr = BigInt(api.GetSidSubAuthority(sidPtr, count - 1));
    const ridBuf = Buffer.alloc(4);
    api.RtlMoveMemory(ridBuf, ridPtr, 4);
    return ridBuf.readUInt32LE(0) < SECURITY_MANDATORY_MEDIUM_RID;
  } finally {
    api.CloseHandle(hToken);
  }
}

export function checkPrivateFileWin32(path: string): PrivateFileStatus {
  const api = loadApi();
  const handle = api.CreateFileW(path, FILE_READ_ATTRIBUTES | READ_CONTROL,
    FILE_SHARE_ALL, null, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, 0n);
  if (isInvalidHandle(handle)) {
    const code = api.GetLastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return 'absent';
    return 'unreadable';
  }
  try {
    const info = readHandleFileInfo(BigInt(handle));
    if (info.fileType !== FILE_TYPE_DISK || (info.attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 ||
        (info.attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0) {
      return 'not_regular_file';
    }
    const ownerOut = Buffer.alloc(8);
    const daclOut = Buffer.alloc(8);
    const sdOut = Buffer.alloc(8);
    const secErr = api.GetSecurityInfo(
      handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      ownerOut, null, daclOut, null, sdOut,
    );
    if (secErr !== 0) return 'unreadable';
    const sdPtr = sdOut.readBigUInt64LE(0);
    try {
      const ownerPtr = ownerOut.readBigUInt64LE(0);
      const daclPtr = daclOut.readBigUInt64LE(0);
      if (ownerPtr === 0n) return 'owner';
      const ownSid = currentUserSid();
      const fileOwnerSid = sidToString(api, ownerPtr);
      if (fileOwnerSid !== ownSid) return 'owner';
      // NULL DACL grants unrestricted access to Everyone.
      if (daclPtr === 0n) return 'permissions';
      const aclInfo = Buffer.alloc(12);
      if (!api.GetAclInformation(daclPtr, aclInfo, 12, AclSizeInformation)) return 'unreadable';
      const aceCount = aclInfo.readUInt32LE(0);
      const aceOut = Buffer.alloc(8);
      const aceHeader = Buffer.alloc(4);
      for (let i = 0; i < aceCount; i++) {
        if (!api.GetAce(daclPtr, i, aceOut)) return 'unreadable';
        const acePtr = aceOut.readBigUInt64LE(0);
        api.RtlMoveMemory(aceHeader, acePtr, 4);
        const aceType = aceHeader.readUInt8(0);
        if (aceType === ACCESS_ALLOWED_ACE_TYPE) {
          // ACCESS_ALLOWED_ACE: Header(4) + Mask(4) + SidStart(...)
          const trusteeSid = sidToString(api, acePtr + 8n);
          if (trusteeSid !== ownSid && !ALLOWED_SYSTEM_SIDS.has(trusteeSid)) {
            return 'permissions';
          }
        }
      }
      return 'ok';
    } finally {
      if (sdPtr !== 0n) api.LocalFree(sdPtr);
    }
  } catch {
    return 'unreadable';
  } finally {
    api.CloseHandle(handle);
  }
}

export function restrictPrivateFileWin32(path: string): void {
  const api = loadApi();
  const ownSid = currentUserSid();
  // Protected DACL: blocks inheritance and replaces all existing explicit ACEs with owner + SYSTEM only.
  const sddl = `D:P(A;;FA;;;${ownSid})(A;;FA;;;SY)`;
  const sdOut = Buffer.alloc(8);
  if (!api.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, sdOut, null)) {
    throw win32Error('ConvertStringSecurityDescriptorToSecurityDescriptorW', api.GetLastError());
  }
  const sdPtr = sdOut.readBigUInt64LE(0);
  try {
    const present = Buffer.alloc(4);
    const daclOut = Buffer.alloc(8);
    const defaulted = Buffer.alloc(4);
    if (!api.GetSecurityDescriptorDacl(sdPtr, present, daclOut, defaulted) || present.readUInt32LE(0) === 0) {
      throw win32Error('GetSecurityDescriptorDacl', api.GetLastError());
    }
    const daclPtr = daclOut.readBigUInt64LE(0);
    const handle = api.CreateFileW(
      path,
      FILE_READ_ATTRIBUTES | READ_CONTROL | WRITE_DAC,
      FILE_SHARE_ALL,
      null,
      OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT,
      0n,
    );
    if (isInvalidHandle(handle)) {
      throw win32Error(`CreateFileW(${path})`, api.GetLastError());
    }
    try {
      const info = readHandleFileInfo(BigInt(handle));
      if ((info.attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
        throw Object.assign(new Error(`Refusing to modify DACL on reparse point: ${path}`), { code: 'ELOOP' });
      }
      if ((info.attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0) {
        throw Object.assign(new Error(`Refusing to modify file DACL on directory: ${path}`), { code: 'EISDIR' });
      }
      const secInfo = (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) >>> 0;
      const err = api.SetSecurityInfo(handle, SE_FILE_OBJECT, secInfo, 0n, 0n, daclPtr, 0n);
      if (err !== 0) {
        throw win32Error(`SetSecurityInfo(${path})`, err);
      }
    } finally {
      api.CloseHandle(handle);
    }
  } finally {
    if (sdPtr !== 0n) api.LocalFree(sdPtr);
  }
}

export function queryJobPids(jobName: string): number[] | null {
  const api = loadApi();
  const hJob = api.OpenJobObjectW(JOB_OBJECT_QUERY, 0, jobName);
  if (isInvalidHandle(hJob)) {
    const code = api.GetLastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return null;
    throw win32Error(`OpenJobObjectW(${jobName})`, code);
  }
  try {
    let capacity = 64;
    for (;;) {
      const buf = Buffer.alloc(8 + capacity * 8);
      const retLen = Buffer.alloc(4);
      const ok = api.QueryInformationJobObject(hJob, JobObjectBasicProcessIdList, buf, buf.length, retLen);
      if (ok) {
        const count = buf.readUInt32LE(4);
        const pids: number[] = [];
        for (let i = 0; i < count; i++) {
          const pid = Number(buf.readBigUInt64LE(8 + i * 8));
          if (pid > 0) pids.push(pid);
        }
        return pids;
      }
      const code = api.GetLastError();
      if (code === ERROR_MORE_DATA && capacity < 65536) {
        capacity *= 2;
        continue;
      }
      throw win32Error(`QueryInformationJobObject(${jobName})`, code);
    }
  } finally {
    api.CloseHandle(hJob);
  }
}

export function terminateNamedJob(jobName: string, exitCode = 1): boolean {
  const api = loadApi();
  const hJob = api.OpenJobObjectW(JOB_OBJECT_TERMINATE, 0, jobName);
  if (isInvalidHandle(hJob)) {
    const code = api.GetLastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return false;
    throw win32Error(`OpenJobObjectW(${jobName})`, code);
  }
  try {
    if (!api.TerminateJobObject(hJob, exitCode)) {
      throw win32Error(`TerminateJobObject(${jobName})`, api.GetLastError());
    }
    return true;
  } finally {
    api.CloseHandle(hJob);
  }
}

const EVENT_MODIFY_STATE = 0x0002;
const WAIT_OBJECT_0 = 0x00000000;

export function createNamedEventWin32(name: string): bigint {
  const api = loadApi();
  const handle = api.CreateEventW(null, 1, 0, name);
  if (isInvalidHandle(handle)) {
    throw win32Error(`CreateEventW(${name})`, api.GetLastError());
  }
  return BigInt(handle);
}

export function isEventSignaledWin32(handle: bigint): boolean {
  return loadApi().WaitForSingleObject(handle, 0) === WAIT_OBJECT_0;
}

export function closeHandleWin32(handle: bigint): void {
  if (!isInvalidHandle(handle)) loadApi().CloseHandle(handle);
}

export function signalNamedEventWin32(name: string): boolean {
  const api = loadApi();
  const handle = api.OpenEventW(EVENT_MODIFY_STATE, 0, name);
  if (isInvalidHandle(handle)) {
    const code = api.GetLastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return false;
    throw win32Error(`OpenEventW(${name})`, code);
  }
  try {
    return api.SetEvent(handle) !== 0;
  } finally {
    api.CloseHandle(handle);
  }
}

export function isCurrentProcessInNamedJobWin32(jobName: string): boolean {
  const api = loadApi();
  const hJob = api.OpenJobObjectW(JOB_OBJECT_QUERY, 0, jobName);
  if (isInvalidHandle(hJob)) {
    const code = api.GetLastError();
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return false;
    throw win32Error(`OpenJobObjectW(${jobName})`, code);
  }
  try {
    const out = Buffer.alloc(4);
    if (!api.IsProcessInJob(api.GetCurrentProcess(), hJob, out)) {
      throw win32Error(`IsProcessInJob(${jobName})`, api.GetLastError());
    }
    return out.readInt32LE(0) !== 0;
  } finally {
    api.CloseHandle(hJob);
  }
}

export function isProcessAliveWin32(pid: number): boolean {
  const api = loadApi();
  const hProc = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (isInvalidHandle(hProc)) {
    const code = api.GetLastError();
    if (code === ERROR_INVALID_PARAMETER || code === ERROR_FILE_NOT_FOUND) return false;
    if (code === ERROR_ACCESS_DENIED) return true;
    throw win32Error(`OpenProcess(${pid})`, code);
  }
  try {
    const exitCode = Buffer.alloc(4);
    if (!api.GetExitCodeProcess(hProc, exitCode)) return false;
    return exitCode.readUInt32LE(0) === STILL_ACTIVE;
  } finally {
    api.CloseHandle(hProc);
  }
}

export function terminateProcessWin32(pid: number, exitCode = 1): boolean {
  const api = loadApi();
  const hProc = api.OpenProcess(PROCESS_TERMINATE, 0, pid);
  if (isInvalidHandle(hProc)) {
    const code = api.GetLastError();
    if (code === ERROR_INVALID_PARAMETER || code === ERROR_FILE_NOT_FOUND) return false;
    throw win32Error(`OpenProcess(TERMINATE, ${pid})`, code);
  }
  try {
    if (!api.TerminateProcess(hProc, exitCode)) {
      const code = api.GetLastError();
      if (code === ERROR_ACCESS_DENIED && !isProcessAliveWin32(pid)) return false;
      throw win32Error(`TerminateProcess(${pid})`, code);
    }
    return true;
  } finally {
    api.CloseHandle(hProc);
  }
}

export function processCreationFiletime(pid: number): bigint | null {
  const api = loadApi();
  const hProc = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (isInvalidHandle(hProc)) return null;
  try {
    const exitCode = Buffer.alloc(4);
    if (!api.GetExitCodeProcess(hProc, exitCode) || exitCode.readUInt32LE(0) !== STILL_ACTIVE) return null;
    const creation = Buffer.alloc(8), exit = Buffer.alloc(8), kernel = Buffer.alloc(8), user = Buffer.alloc(8);
    if (!api.GetProcessTimes(hProc, creation, exit, kernel, user)) return null;
    return creation.readBigUInt64LE(0);
  } finally {
    api.CloseHandle(hProc);
  }
}

export function processSessionIdWin32(pid: number): number {
  const api = loadApi();
  const out = Buffer.alloc(4);
  return api.ProcessIdToSessionId(pid, out) ? out.readUInt32LE(0) : 0;
}

export function readBootIdWin32(): string {
  const api = loadApi();
  // Prefer the kernel boot counter from the registry when present (invariant across sleep and NTP adjustments).
  const regData = Buffer.alloc(4);
  const regSize = Buffer.alloc(4);
  regSize.writeUInt32LE(4, 0);
  const status = api.RegGetValueW(
    HKEY_LOCAL_MACHINE,
    'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters',
    'BootId',
    RRF_RT_REG_DWORD,
    null,
    regData,
    regSize,
  );
  if (status === 0) {
    return `win-boot-${regData.readUInt32LE(0)}`;
  }
  // Fallback: SystemTimeOfDayInformation (BootTime at offset 0, BootTimeBias at offset 32).
  const tod = Buffer.alloc(48);
  const retLen = Buffer.alloc(4);
  const ntStatus = api.NtQuerySystemInformation(SystemTimeOfDayInformation, tod, tod.length, retLen);
  if (ntStatus !== 0) {
    throw new Error(`NtQuerySystemInformation(SystemTimeOfDayInformation) failed: 0x${(ntStatus >>> 0).toString(16)}`);
  }
  const bootTime = tod.readBigInt64LE(0);
  const bias = tod.readBigInt64LE(32);
  return `win-boottime-${(bootTime - bias).toString()}`;
}

export function listProcessParentsWin32(): Map<number, number> {
  const api = loadApi();
  const snap = api.CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
  if (isInvalidHandle(snap)) throw win32Error('CreateToolhelp32Snapshot', api.GetLastError());
  try {
    const parents = new Map<number, number>();
    const entry = Buffer.alloc(568); // x64 PROCESSENTRY32W
    entry.writeUInt32LE(entry.length, 0);
    let next = api.Process32FirstW(snap, entry);
    for (let count = 0; next && count < 1_000_000; count++) {
      const pid = entry.readUInt32LE(8);
      const ppid = entry.readUInt32LE(32);
      if (pid > 0) parents.set(pid, ppid);
      entry.writeUInt32LE(entry.length, 0);
      next = api.Process32NextW(snap, entry);
    }
    return parents;
  } finally {
    api.CloseHandle(snap);
  }
}

export function listOwnProcessCommandLinesWin32(): { pid: number; command: string; unreadable?: boolean }[] {
  const api = loadApi();
  const ownSid = currentUserSid();
  const parents = listProcessParentsWin32();
  const results: { pid: number; command: string; unreadable?: boolean }[] = [];
  for (const pid of parents.keys()) {
    const hProc = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (isInvalidHandle(hProc)) continue;
    try {
      const exitCode = Buffer.alloc(4);
      if (!api.GetExitCodeProcess(hProc, exitCode) || exitCode.readUInt32LE(0) !== STILL_ACTIVE) continue;
      // Only return processes belonging to the current user SID.
      let hToken: bigint;
      try { hToken = openProcessTokenHandle(api, hProc); } catch { continue; }
      let procSid: string;
      try {
        const userBuf = queryTokenBuffer(api, hToken, TokenUser);
        procSid = sidToString(api, userBuf.readBigUInt64LE(0));
      } catch {
        continue;
      } finally {
        api.CloseHandle(hToken);
      }
      if (procSid !== ownSid) continue;

      let bufSize = 4096;
      const retLen = Buffer.alloc(4);
      let buf = Buffer.alloc(bufSize);
      let ntStatus = api.NtQueryInformationProcess(hProc, ProcessCommandLineInformation, buf, bufSize, retLen);
      if (ntStatus !== 0) {
        const needed = retLen.readUInt32LE(0);
        if (needed > bufSize && needed <= 1024 * 1024) {
          bufSize = needed;
          buf = Buffer.alloc(bufSize);
          ntStatus = api.NtQueryInformationProcess(hProc, ProcessCommandLineInformation, buf, bufSize, retLen);
        }
      }
      if (ntStatus !== 0) {
        // Conservative: a same-user live process whose command line could not be read may still hold a release.
        results.push({ pid, command: '', unreadable: true });
        continue;
      }
      const byteLen = buf.readUInt16LE(0);
      const strPtr = buf.readBigUInt64LE(8);
      if (byteLen === 0 || strPtr === 0n) continue;
      const cmdBytes = Buffer.alloc(byteLen);
      api.RtlMoveMemory(cmdBytes, strPtr, byteLen);
      const command = cmdBytes.toString('utf16le').replace(/\0+$/, '');
      if (command) results.push({ pid, command });
    } finally {
      api.CloseHandle(hProc);
    }
  }
  return results;
}
