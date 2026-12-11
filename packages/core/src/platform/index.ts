/** Select one host implementation before storage or Run control starts. */
import { PROBLEM_CODE, Problem } from '../errors.js';
import { darwinAdapter } from './darwin.js';
import { linuxAdapter } from './linux.js';
import { windowsAdapter } from './windows.js';
import type { HostAdapter } from './types.js';

function selectHost(): HostAdapter {
  if (process.platform === 'darwin' && process.arch === 'arm64') return darwinAdapter;
  if (process.platform === 'linux' && process.arch === 'x64') return linuxAdapter;
  if (process.platform === 'win32' && process.arch === 'x64') return windowsAdapter;
  throw new Problem(PROBLEM_CODE.unsupportedPlatform,
    `alpacawork requires macOS arm64, Linux x64, or Windows x64; ${process.platform} ${process.arch} is unsupported`);
}

export const platform = selectHost();
