import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAgentsConfigText } from '@alpacawork/contract/config-yaml';
import { Problem } from '@alpacawork/core';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { posixPaths } from '../packages/core/dist/platform/posix-boundary.js';
import { windowsPaths } from '../packages/core/dist/platform/windows-user.js';

const config = (command: string) => `agents:\n  codex:\n    command: ${JSON.stringify(command)}\n`;
const issuePaths = (command: string, isAbsolute: (path: string) => boolean) =>
  checkAgentsConfigText(config(command), isAbsolute).issues.map(issue => [issue.line, issue.path]);

test('an agent command is admitted only when the host calls it an absolute path without arguments', () => {
  // The Windows rule, run here on this OS, accepts both drive forms and UNC; POSIX keeps its own rule.
  for (const command of ['C:\\Tools\\claude.exe', 'C:/Tools/claude.exe', '\\\\server\\share\\tools\\claude.exe'])
    assert.deepEqual(issuePaths(command, windowsPaths.isAbsolute), [], command);
  assert.deepEqual(issuePaths('/opt/tools/claude', posixPaths.isAbsolute), []);
  for (const [command, isAbsolute] of [
    ['C:\\Tools\\claude.exe', posixPaths.isAbsolute],
    ['/opt/tools/claude', windowsPaths.isAbsolute],
    ['tools\\claude.exe', windowsPaths.isAbsolute],
    ['C:\\Tools\\claude.exe --verbose', windowsPaths.isAbsolute],
    ['C:\\Tools\\claude.exe\r\n', windowsPaths.isAbsolute],
    ['C:\\Tools\\claude.exe\0', windowsPaths.isAbsolute],
  ] as const) assert.deepEqual(issuePaths(command, isAbsolute), [[3, 'agents.codex.command']], command);

  // Config admission uses the selected host's own rule, not a second copy in the contract.
  const accepted = process.platform === 'win32' ? 'C:\\Tools\\claude.exe' : '/opt/tools/claude';
  const refused = process.platform === 'win32' ? '/opt/tools/claude' : 'C:\\Tools\\claude.exe';
  assert.equal(parseAgentsSettings(config(accepted)).agents.codex.command, accepted);
  assert.throws(() => parseAgentsSettings(config(refused)), /absolute executable path/);
  // The screen reads this issue to put the refusal under the card's command field.
  try { parseAgentsSettings(config(refused)); assert.fail('expected a refusal'); }
  catch (error) {
    assert.ok(error instanceof Problem);
    assert.deepEqual(error.issues?.map(issue => issue.path), ['agents.codex.command']);
    assert.deepEqual(error.issues?.[0]?.params, { line: 3 });
  }
});
