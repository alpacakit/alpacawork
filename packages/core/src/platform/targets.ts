/**
 * Supported distribution targets as pure data, independent of the host OS currently running.
 * Packaging on Linux reads this table to validate closures for every supported target.
 */
export const PLATFORM_TARGETS = ['linux-x64-glibc', 'darwin-arm64', 'win32-x64'] as const;
export type PlatformTarget = (typeof PLATFORM_TARGETS)[number];

export type PlatformTargetInfo = {
  readonly id: PlatformTarget;
  readonly os: 'linux' | 'darwin' | 'win32';
  readonly arch: 'x64' | 'arm64';
  readonly libc: 'glibc' | null;
  /** Platform segment used by native optional packages (`@koromix/koffi-*`, `@github/copilot-sdk-*`). */
  readonly packagePlatform: 'linux-x64' | 'darwin-arm64' | 'win32-x64';
  readonly binaryFormat: 'elf-x64' | 'macho-arm64' | 'pe-x64';
  readonly executableSuffix: '' | '.exe';
};

export const PLATFORM_TARGET_TABLE: Readonly<Record<PlatformTarget, PlatformTargetInfo>> = {
  'linux-x64-glibc': {
    id: 'linux-x64-glibc',
    os: 'linux',
    arch: 'x64',
    libc: 'glibc',
    packagePlatform: 'linux-x64',
    binaryFormat: 'elf-x64',
    executableSuffix: '',
  },
  'darwin-arm64': {
    id: 'darwin-arm64',
    os: 'darwin',
    arch: 'arm64',
    libc: null,
    packagePlatform: 'darwin-arm64',
    binaryFormat: 'macho-arm64',
    executableSuffix: '',
  },
  'win32-x64': {
    id: 'win32-x64',
    os: 'win32',
    arch: 'x64',
    libc: null,
    packagePlatform: 'win32-x64',
    binaryFormat: 'pe-x64',
    executableSuffix: '.exe',
  },
};

export function targetInfo(target: PlatformTarget): PlatformTargetInfo {
  return PLATFORM_TARGET_TABLE[target];
}

export function isPlatformTarget(value: string): value is PlatformTarget {
  return (PLATFORM_TARGETS as readonly string[]).includes(value);
}
