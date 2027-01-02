/** What a Run ran under, kept once just before its agent starts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { observeConditions, readConditions, recordConditions } from '@alpacawork/backend/test-dist/runs/conditions.js';

test('a Run keeps once what it could read: each skill folder apart, the person\'s instruction files, and a digest that moves with each', t => {
  const home = mkdtempSync(join(tmpdir(), 'run-conditions-')), work = join(home, 'work'), run = join(home, 'run');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(run);
  const skill = (folder: string, text: string) => { mkdirSync(join(folder, 'example'), { recursive: true }); writeFileSync(join(folder, 'example', 'SKILL.md'), text); };
  skill(join(home, '.agents/skills'), 'v1'); skill(join(work, '.claude/skills'), 'v1'); skill(join(work, '.agents/skills'), 'v1');
  mkdirSync(join(home, '.agents'), { recursive: true }); writeFileSync(join(home, '.agents/AGENTS.md'), 'rules v1');
  const observe = () => observeConditions({ adapter: 'codex', cwd: work, version: '0.1.7', release: null, home });
  const first = observe();
  recordConditions(run, () => first);
  skill(join(work, '.claude/skills'), 'v2'); writeFileSync(join(home, '.agents/AGENTS.md'), 'rules v2');
  // A manager started again for the same Run keeps what the first saw.
  recordConditions(run, observe);
  assert.deepEqual(readConditions(run), first);
  const later = observe(), digests = (c: typeof first) => c.skills.map(({ scope, folder, items }) => [scope, folder.slice(home.length), items[0]!.digest]);
  assert.deepEqual(first.skills.map(({ scope, folder }) => [scope, folder.slice(home.length)]),
    [['personal', '/.agents/skills'], ['project', '/work/.claude/skills'], ['project', '/work/.agents/skills']]);
  // Only the updated folder's skill and the updated instruction file read differently.
  assert.deepEqual(digests(first).map((each, at) => each[2] === digests(later)[at]![2]), [true, false, true]);
  assert.deepEqual(first.instructions.map(item => item.path.slice(home.length)), ['/.agents/AGENTS.md']);
  assert.notEqual(first.instructions[0]!.digest, later.instructions[0]!.digest);
  assert.equal(first.cwd.commit, null);
});

test('the personal instruction file of every agent is among what a Run ran under', () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-conditions-'));
  try {
    const files = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.gemini/GEMINI.md', '.grok/AGENTS.md', '.copilot/copilot-instructions.md',
      '.pi/agent/AGENTS.md', '.config/opencode/AGENTS.md'];
    for (const file of files) { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), file); }
    const { instructions } = observeConditions({ adapter: 'codex', cwd: home, version: '0.1.7', release: null, home });
    assert.deepEqual(instructions.map(item => item.path).sort(), files.map(file => join(home, file)).sort());
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a Run records the skills of each folder its agent reads, and of a project\'s folders for any agent', () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-conditions-')), work = join(home, 'work');
  try {
    const personal = ['.agents/skills', '.claude/skills', '.codex/skills', '.gemini/config/skills', '.grok/skills', '.copilot/skills', '.pi/agent/skills', '.config/opencode/skills'];
    const project = ['.agents/skills', '.claude/skills', '.github/skills', '.grok/skills', '.opencode/skills', '.pi/skills'];
    for (const folder of [...personal.map(each => join(home, each)), ...project.map(each => join(work, each))]) mkdirSync(join(folder, 'example'), { recursive: true });
    const read = (adapter: string, scope: string) => observeConditions({ adapter, cwd: work, version: '0.1.7', release: null, home }).skills
      .filter(folder => folder.scope === scope).map(({ folder }) => folder.slice((scope === 'personal' ? home : work).length + 1)).sort();
    assert.deepEqual(Object.fromEntries(['claude', 'codex', 'agy', 'grok', 'copilot', 'pi', 'opencode', 'custom'].map(adapter => [adapter, read(adapter, 'personal')])), {
      claude: ['.claude/skills'], codex: ['.agents/skills', '.codex/skills'], agy: ['.agents/skills', '.gemini/config/skills'],
      grok: ['.agents/skills', '.claude/skills', '.grok/skills'], copilot: ['.agents/skills', '.copilot/skills'],
      pi: ['.agents/skills', '.pi/agent/skills'], opencode: ['.agents/skills', '.claude/skills', '.config/opencode/skills'], custom: ['.agents/skills'],
    });
    assert.deepEqual(read('grok', 'project'), project);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
