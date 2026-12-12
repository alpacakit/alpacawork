/**
 * Win32 FFI helpers for non-security file and volume boundaries (open-handle path
 * verification and workspace volume/cloud-sync detection). Never loads DLLs on module import.
 */
import { existsSync, realpathSync } from 'node:fs';
import { win32 as winPath } from 'node:path';
import { check, native } from './windows-native.js';
import type { Environment, WorkspaceLocationIssue } from './types.js';

const FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
const DRIVE_REMOTE = 4;
const INVALID_HANDLE = -1n;

let api: ReturnType<typeof load> | undefined;
function load() {
  const kernel = native('kernel32.dll');
  const uv = native(process.execPath);
  return {
    uvHandle: uv.func('intptr_t uv_get_osfhandle(int)'),
    getFinalPath: kernel.func('uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t, void *, uint32_t, uint32_t)'),
    getVolumePath: kernel.func('int32_t __stdcall GetVolumePathNameW(str16, void *, uint32_t)'),
    getVolumeInfo: kernel.func('int32_t __stdcall GetVolumeInformationW(str16, void *, uint32_t, void *, void *, void *, void *, uint32_t)'),
    getDriveType: kernel.func('uint32_t __stdcall GetDriveTypeW(str16)'),
    findFirstFile: kernel.func('intptr_t __stdcall FindFirstFileW(str16, void *)'),
    findClose: kernel.func('int32_t __stdcall FindClose(intptr_t)'),
  };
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
