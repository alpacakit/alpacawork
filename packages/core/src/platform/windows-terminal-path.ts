import { check, native } from './windows-native.js';
import { currentProcessToken, wideText } from './windows-security.js';

/**
 * Windows makes a new terminal's environment from the machine's and the user's settings. Asking for that same
 * environment, rather than reading the two Path values, also expands variables added since this process started.
 */
export function windowsTerminalPath(): string {
  const library = native('userenv.dll');
  const block = Buffer.alloc(8);
  // TOKEN_QUERY | TOKEN_DUPLICATE
  currentProcessToken(0xa, token =>
    check(library.func('int CreateEnvironmentBlock(void *, intptr_t, int)')(block, token, 0), 'CreateEnvironmentBlock'));
  const start = block.readBigUInt64LE();
  try {
    // NAME=VALUE texts one after another, ended by an empty one.
    for (let at = start; ;) {
      const text = wideText(at);
      if (!text) return '';
      if (/^path=/i.test(text)) return text.slice(5).split(';').map(path => path.replace(/^"(.*)"$/, '$1')).join(';');
      at += BigInt((text.length + 1) * 2);
    }
  } finally { library.func('int DestroyEnvironmentBlock(uintptr_t)')(start); }
}
