/** The host and the packaging tools use the same target names, including when cross-packaging. */
export const TARGETS = {
  'linux-x64-glibc': { os: 'linux', arch: 'x64', libc: 'glibc', format: 'elf', runtime: 'copilot-runtime' },
  'darwin-arm64': { os: 'darwin', arch: 'arm64', libc: null, format: 'mach', runtime: 'copilot-runtime' },
  'win32-x64': { os: 'win32', arch: 'x64', libc: null, format: 'pe', runtime: 'copilot-runtime.exe' },
} as const;
export type HostTarget = keyof typeof TARGETS;

export const PACKAGE_TARGETS = Object.keys(TARGETS) as HostTarget[];
export function isHostTarget(value: unknown): value is HostTarget {
  return typeof value === 'string' && Object.hasOwn(TARGETS, value);
}

export function hostTarget(): HostTarget | null {
  return PACKAGE_TARGETS.find(name => {
    const { os, arch, libc } = TARGETS[name];
    return os === process.platform && arch === process.arch &&
      (libc === null || !!(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime);
  }) ?? null;
}

export function matchesNativeImage(target: HostTarget, bytes: Buffer): boolean {
  if (bytes.length < 20) return false;
  const magic = bytes.subarray(0, 4).toString('hex');
  switch (TARGETS[target].format) {
    case 'elf':
      return magic === '7f454c46' && bytes[4] === 2 && bytes[5] === 1 && bytes.readUInt16LE(18) === 62;
    case 'pe': {
      if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return false;
      const offset = bytes.readUInt32LE(60);
      return offset <= bytes.length - 26 && bytes.readUInt32LE(offset) === 0x4550 &&
        bytes.readUInt16LE(offset + 4) === 0x8664 && bytes.readUInt16LE(offset + 24) === 0x20b;
    }
    case 'mach': {
      const arm64 = 0x0100000c;
      if (magic === 'cffaedfe') return bytes.readUInt32LE(4) === arm64;
      if (magic === 'feedfacf') return bytes.readUInt32BE(4) === arm64;
      if (magic !== 'cafebabe' && magic !== 'bebafeca') return false;
      const word = (offset: number) => magic === 'cafebabe' ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset);
      const count = word(4);
      return count > 0 && count <= 64 && 8 + count * 20 <= bytes.length &&
        Array.from({ length: count }, (_, i) => word(8 + i * 20)).includes(arm64);
    }
  }
}
