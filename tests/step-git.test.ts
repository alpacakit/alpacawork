import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { mergesAsked } from '@alpacawork/backend/test-dist/runs/merge-commands.js';
import { StepGitReader } from '@alpacawork/backend/test-dist/runs/step-git.js';

// The reader asks Git as the server does: this computer's own settings may rewrite an address.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';

const START = Date.parse('2026-12-19T06:00:00.000Z');
const at = (seconds: number) => START + seconds * 1000;
const pull = (number: number) => `https://github.com/acme/app/pull/${number}`;

function scene(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'step-git-'))), repo = join(base, 'app');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const gitAs = (committer: string) => (seconds: number, ...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: {
    ...process.env, GIT_AUTHOR_NAME: 'Synthetic', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic', GIT_COMMITTER_EMAIL: committer, GIT_COMMITTER_DATE: `${at(seconds) / 1000} +0000`,
  } }).trim();
  const git = gitAs('fixture@example.invalid');
  git(-9000, 'init', '-q', '-b', 'main', repo);
  git(-9000, '-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  const commit = (dir: string, seconds: number, subject: string, ...args: string[]) => {
    git(seconds, '-C', dir, 'commit', '-q', '--allow-empty', '-m', subject, ...args);
    return git(seconds, '-C', dir, 'rev-parse', 'HEAD');
  };
  commit(repo, -9000, 'root');
  /** What the remote's main holds after a fetch: a squash merge GitHub made there at that time. */
  const mergedThere = (seconds: number, subject: string, by = 'noreply@github.com') => {
    const sha = gitAs(by)(seconds, '-C', repo, 'commit-tree', '-m', subject, 'HEAD^{tree}', '-p',
      git(seconds, '-C', repo, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main') || 'HEAD');
    git(seconds, '-C', repo, 'update-ref', 'refs/remotes/origin/main', sha);
    return sha;
  };
  const reader = new StepGitReader(base, []);
  let steps = 0;
  /** A step from one second to another, and what Git shows at its end. */
  const step = (from: number, to: number, script: string, work: () => unknown = () => {}, failed = false) => {
    const id = String(steps++);
    reader.started(id, { script, cwd: null }, at(from));
    work();
    return reader.ended(id, at(to), failed);
  };
  return { base, repo, git, commit, mergedThere, reader, step };
}

test('a commit is found however the command is written and wherever it goes, by its whole SHA', t => {
  const { base, repo, git, commit, step } = scene(t);
  let sha = '', seconds = 0;
  const side = join(base, 'side');
  git(-9000, '-C', repo, 'worktree', 'add', '-q', '-b', 'side', side);
  for (const [script, dir, branch] of [
    [`cd ${repo} && git commit -q -m one`, repo, 'main'],
    ['git add . && git commit -q -m two', repo, 'main'],
    [`git -C ${repo} commit -qm "$(cat message.txt)"`, repo, 'main'],
    [`W=${side}; cd "$W" && git commit -q -F - <<'M'\ntext\nM`, side, 'side'],
    [`out=$(cd '${side}' && git commit -m five)`, side, 'side'],
    ['git -C app status; git -C side commit -q -m six', side, 'side'],
    ['git -C app -C ../side commit -q -m seven', side, 'side'],
  ] as const) {
    seconds += 100;
    const found = step(seconds, seconds + 2, script, () => { sha = commit(dir, seconds + 1, `Subject ${seconds}`); });
    assert.deepEqual(found, { commits: [{ sha, at: new Date(at(seconds + 1)).toISOString(), branch, subject: `Subject ${seconds}`,
      remote: 'https://github.com/acme/app.git' }], merged: [] }, script);
  }

  const before = sha;
  const amended = step(1000, 1002, `cd ${side} && git commit -q --amend --no-edit`, () => { sha = commit(side, 1001, 'Amended', '--amend'); });
  assert.deepEqual(amended?.commits.map(item => [item.sha, item.previous]), [[sha, before]]);

  // The work copy a commit was made in may be gone by the time anyone reads the Run.
  step(1100, 1102, `cd ${side} && git commit -q -m kept`, () => { sha = commit(side, 1101, 'Kept'); });
  git(1200, '-C', repo, 'worktree', 'remove', '--force', side);
  assert.equal(git(1200, '-C', repo, 'rev-parse', 'side'), sha);
});

test('a commit another made, or made at another time, is not the step\'s', t => {
  const { base, repo, git, commit, step } = scene(t);
  const other = join(base, 'other');
  git(-9000, '-C', repo, 'worktree', 'add', '-q', '-b', 'other', other);
  assert.equal(step(100, 102, `cd ${repo} && git commit -q -m x`, () => commit(other, 101, 'Elsewhere')), undefined);
  commit(repo, 150, 'Between the steps');
  assert.equal(step(200, 202, `cd ${repo} && git commit -q -m x`), undefined);
  assert.equal(step(300, 302, `cd ${repo} && git status`, () => commit(repo, 301, 'By another')), undefined);
});

test('each merge is read from its own command, whatever else the script names', () => {
  const PR = '"$PR"';
  for (const [script, ...asked] of [
    ['gh api repos/cli/cli/releases/latest; gh pr merge 15 --squash', [undefined, '15']],
    ['gh pr merge --squash --body "see https://github.com/acme/other/pull/3; gh" 15 && gh run list -R acme/tools', [undefined, '15']],
    ['gh pr merge 15 -R Acme/Other; gh pr merge 16', ['acme/other', '15'], [undefined, '16']],
    ['gh pr merge -Racme/other 15 | cat', ['acme/other', '15']],
    ['gh pr merge "15" --repo=github.com/acme/other', ['acme/other', '15']],
    ['GH_REPO=acme/other timeout 60 gh pr merge 15; gh pr merge 16', ['acme/other', '15'], [undefined, '16']],
    ['export GH_REPO="acme/other"\ngh pr merge 15', ['acme/other', '15']],
    ['gh pr merge \\\n  --subject \'Fix 9 rows\' \\\n  15', [undefined, '15']],
    ['gh pr merge https://github.com/acme/other/pull/15 --squash', ['acme/other', '15']],
    ['out=$(gh pr merge 15 --squash 2>&1)', [undefined, '15']],
    ["bash -c 'cd app && gh pr merge 15'", [undefined, '15']],
    [`for PR in 15 16; do gh pr merge ${PR} -R "$REPO"; done`, [null, null]],
    ['gh pr merge --squash --delete-branch', [undefined, undefined]],
    ['gh api -X PUT repos/acme/other/pulls/15/merge -f merge_method=squash', ['acme/other', '15']],
    ['gh api --method PUT "repos/$REPO/pulls/$PR/merge"', [null, null]],
    ['gh api "repos/{owner}/{repo}/pulls/15/merge" -XPUT', [undefined, '15']],
    ['gh api repos/acme/app/pulls/15/merge; gh pr view 15; gh pr checks 15 --watch'],
  ] as [string, ...[string | null | undefined, string | null | undefined][]][])
    assert.deepEqual(mergesAsked(script).map(({ repository, number }) => [repository, number]), asked, script);
});

test('a merge that prints nothing is found once the main branch is fetched, in the same step or a later one', t => {
  const { repo, mergedThere, step } = scene(t);
  let sha = '';
  assert.deepEqual(step(100, 110, `cd ${repo} && gh pr merge 7 --squash && git fetch -q`, () => { sha = mergedThere(105, 'Add a page (#7)'); }),
    { commits: [], merged: [{ url: pull(7), sha, at: new Date(at(105)).toISOString() }] });

  assert.equal(step(200, 205, `cd ${repo} && gh pr merge ${pull(8)} --squash >/dev/null 2>&1`), undefined);
  assert.deepEqual(step(250, 260, `cd ${repo} && git merge --ff-only origin/main; gh pr merge 12 --squash --subject 'Fix 0 rows' && git fetch`, () => mergedThere(255, 'After another merge (#12)'))
    ?.merged.map(item => item.url), [pull(12)]);
  assert.deepEqual(step(300, 305, 'git fetch -q', () => { sha = mergedThere(203, 'Fix a page (#8)'); })?.merged.map(item => [item.url, item.sha]), [[pull(8), sha]]);
  assert.equal(step(310, 311, 'true'), undefined, 'a merge is told once');

  // The number is in a variable, or nowhere.
  assert.deepEqual(step(400, 410, `PR=9; cd ${repo}; gh pr merge "$PR" --squash; git fetch`, () => {
    mergedThere(404, 'By another (#10)'); mergedThere(405, 'Mine (#9)');
  })?.merged.map(item => item.url), [pull(9)]);
  assert.deepEqual(step(500, 510, `cd ${repo} && gh pr merge --squash && git fetch`, () => mergedThere(505, 'The branch of this copy (#11)'))
    ?.merged.map(item => item.url), [pull(11)]);
});

test('a pull request another merged is not the step\'s', t => {
  const { repo, mergedThere, step } = scene(t);
  assert.equal(step(100, 110, `cd ${repo} && gh pr merge 7 && git fetch`, () => mergedThere(105, 'By another (#8)')), undefined);
  assert.equal(step(200, 210, `cd ${repo} && gh pr view 7; git fetch`, () => mergedThere(205, 'By another (#9)')), undefined);
  assert.equal(step(5000, 5010, `cd ${repo} && git fetch`, () => mergedThere(5005, 'Merged again much later (#7)')), undefined);
  assert.equal(step(6000, 6010, `cd ${repo} && gh pr merge && git fetch`, () => { mergedThere(6004, 'One (#12)'); mergedThere(6005, 'Two (#13)'); }), undefined,
    'of two, nothing says which');
  assert.equal(step(7000, 7010, `cd ${repo} && gh pr merge 14 --auto && git fetch`, () => mergedThere(7005, 'Written on a branch (#14)', 'fixture@example.invalid')), undefined,
    'a commit GitHub did not make merges nothing');
  assert.equal(step(8000, 8010, `cd ${repo} && gh pr merge 15 -R acme/other; git fetch`, () => mergedThere(8005, 'The same number here (#15)')), undefined);
  assert.deepEqual(step(9000, 9010, `cd ${repo} && gh pr merge 16 -R acme/other; gh pr merge 17; git fetch`, () => { mergedThere(9004, 'By another (#16)'); mergedThere(9005, 'Mine (#17)'); })
    ?.merged.map(item => item.url), [pull(17)]);
});

test('a restarted manager does not tell again what the journal holds, and a folder outside Git is passed over', t => {
  const { base, repo, commit } = scene(t);
  const sha = commit(repo, 100, 'Held');
  const held = { commits: [{ sha, at: new Date(at(100)).toISOString(), branch: 'main', subject: 'Held', remote: null }], merged: [] };
  const reader = new StepGitReader(base, [{ event: 'end', line: 0, id: 'a', at: new Date(at(101)).toISOString(), source: 'observed', state: 'done', output: null, git: held }]);
  reader.started('b', { script: `cd ${repo} && git commit -q -m x`, cwd: null }, at(101));
  assert.equal(reader.ended('b', at(102), false), undefined);
  writeFileSync(join(base, 'note.txt'), '');
  reader.started('c', { script: `cd ${base} && git commit -q -m x`, cwd: null }, at(103));
  assert.equal(reader.ended('c', at(104), true), undefined);
});

test('a merge asked for before the manager restarted is found after it', t => {
  const { base, repo, mergedThere } = scene(t), script = `cd ${repo} && gh pr merge 7 --squash`;
  // The next manager reads the output from its first line, and the journal already holds this step.
  const reader = new StepGitReader(base, [{ event: 'end', line: 0, id: 'a', at: new Date(at(102)).toISOString(), source: 'observed', state: 'done', output: null }]);
  reader.started('a', { script, cwd: null }, at(100));
  reader.endedBefore('a', at(102), false);
  reader.started('b', { script: 'git fetch', cwd: null }, at(200));
  const sha = mergedThere(101, 'Add a page (#7)');
  assert.deepEqual(reader.ended('b', at(201), false)?.merged.map(item => [item.url, item.sha]), [[pull(7), sha]]);
});
