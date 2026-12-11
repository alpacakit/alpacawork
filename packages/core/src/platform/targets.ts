/** The host and the packaging tools use the same target names, including when cross-packaging. */
export const TARGETS = {
  'linux-x64-glibc': { os: 'linux', arch: 'x64', libc: 'glibc' },
  'darwin-arm64': { os: 'darwin', arch: 'arm64', libc: null },
  'win32-x64': { os: 'win32', arch: 'x64', libc: null },
} as const;
export type HostTarget = keyof typeof TARGETS;
