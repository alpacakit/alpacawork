/** Descriptor operations shared by the selected host ABI. No domain or path policy belongs here. */
import { createRequire } from 'node:module';
import { getSystemErrorName } from 'node:util';
import { hasCode } from '../errors.js';
const require = createRequire(import.meta.url);
export function posixLibc(): import('koffi').LibraryHandle {
  return libc ??= (require('koffi') as typeof import('koffi')).load(
    process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
}
let libc: import('koffi').LibraryHandle | undefined;
let native: ((fd: number, operation: number) => number) | undefined;
const flockNative = (fd: number, operation: number) => (native ??= posixLibc().func('int flock(int fd, int operation)'))(fd, operation);
/** `flock` operations shared by Darwin and Linux `<sys/file.h>`. */
const LOCK_SH = 1, LOCK_EX = 2, LOCK_NB = 4, LOCK_UN = 8;
function ioError(operation: string): NodeJS.ErrnoException {
  const errno = (require('koffi') as typeof import('koffi')).errno(),
    code = getSystemErrorName(-errno);
  return Object.assign(new Error(`${operation}: ${code}`), { code, errno: -errno, syscall: operation });
}
function checked(result: number, operation: string): number {
  if (result < 0) throw ioError(operation);
  return result;
}
/** Takes the exclusive lock without waiting; false when another holder has it. */
export function tryLock(fd: number): boolean {
  try {
    checked(flockNative(fd, LOCK_EX | LOCK_NB), 'flock');
    return true;
  } catch (error) {
    if (hasCode(error, 'EWOULDBLOCK') || hasCode(error, 'EAGAIN')) return false;
    throw error;
  }
}
/** Takes a shared lock without waiting; multiple readers may hold it. */
export function trySharedLock(fd: number): boolean {
  try {
    checked(flockNative(fd, LOCK_SH | LOCK_NB), 'flock');
    return true;
  } catch (error) {
    if (hasCode(error, 'EWOULDBLOCK') || hasCode(error, 'EAGAIN')) return false;
    throw error;
  }
}
export function unlock(fd: number): void {
  checked(flockNative(fd, LOCK_UN), 'flock');
}
