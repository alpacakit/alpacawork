import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { REPOSITORY_SKILL_OFFERS, skillsLatestResponseSchema, skillsResponseSchema } from '@alpacawork/contract';
import { InstalledSkillsStore } from '@alpacawork/core/installed-skills';
import { planRepositorySkillUpdate } from '@alpacawork/backend/test-dist/installation/repository-skill-update.js';
import { recordRepositorySkillPlacement, repositorySkillIdentity } from '@alpacawork/backend/test-dist/installation/repository-skill-placement.js';
import { RepositorySkillVersions } from '@alpacawork/backend/test-dist/installation/repository-skill-versions.js';
import { FirstRunSkills } from '@alpacawork/backend/test-dist/installation/first-run-skills.js';

const first = { sha: 'a'.repeat(40), date: '2026-10-01T12:00:00Z' };
const next = { sha: 'b'.repeat(40), date: '2026-11-01T12:00:00Z' };
const commits = (revision: typeof first) => Response.json([{ sha: revision.sha, commit: { committer: { date: revision.date } } }]);

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'repository-skill-versions-'));
  const root = join(home, '.agents', 'skills');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, root, env: { HOME: home, PATH: '' }, release: home };
}

async function finished(service: FirstRunSkills) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = skillsResponseSchema.parse(await service.status());
    if (status.job?.finished) return status;
    await delay(5);
  }
  throw new Error('Skill job did not finish');
}

test('latest checks GitHub skill paths only and coalesces lookups and retries unavailable dates', async t => {
  const f = fixture(t);
  const paths: string[] = [];
  const service = new FirstRunSkills({ ...f, fetchCommit: async input => {
    const url = new URL(String(input));
    const path = url.searchParams.get('path')!;
    const offer = REPOSITORY_SKILL_OFFERS.find(offer => `skills/${offer.name}` === path)!;
    assert.equal(url.origin + url.pathname, `https://api.github.com/repos/${offer.from.repo}/commits`);
    assert.equal(url.searchParams.get('per_page'), '1');
    paths.push(path);
    return path === 'skills/askmeclearly' ? commits(first) : new Response(null, { status: 403 });
  } });
  t.after(() => service.close());

  assert.ok((await service.status()).skills.every(skill => skill.installedAt === null));
  assert.deepEqual(paths, []);
  const reads = await Promise.all([service.latest(), service.latest()]);
  assert.deepEqual(reads.map(read => skillsLatestResponseSchema.parse(read).skills), Array.from({ length: 2 }, () =>
    REPOSITORY_SKILL_OFFERS.map(({ name }) => ({ name, latestAt: name === 'askmeclearly' ? first.date : null }))));
  assert.deepEqual(paths.sort(), REPOSITORY_SKILL_OFFERS.map(offer => `skills/${offer.name}`).sort());
  await service.latest();
  assert.equal(paths.length, 2 * REPOSITORY_SKILL_OFFERS.length - 1);
  const later = Date.now() + 10 * 60_000 + 1;
  t.mock.method(Date, 'now', () => later);
  await service.latest();
  assert.equal(paths.length, 3 * REPOSITORY_SKILL_OFFERS.length - 1);
});

test('reinstall records the freshly installed GitHub revision without changing the bundled receipt', async t => {
  const f = fixture(t);
  const remote = join(f.root, 'doyourjob', 'SKILL.md'), bundled = join(f.root, 'alpacawork-betterquality', 'SKILL.md');
  mkdirSync(join(f.root, 'doyourjob'), { recursive: true });
  mkdirSync(join(f.root, 'alpacawork-betterquality'));
  writeFileSync(remote, 'existing');
  writeFileSync(bundled, 'bundled');
  writeFileSync(join(f.release, 'package.json'), '{"version":"0.1.0"}');
  const store = new InstalledSkillsStore(f.root);
  const receipt = await store.session(session => {
    session.begin({ operationId: randomUUID(), release: f.release, place: ['alpacawork', 'alpacawork-betterquality'], remove: [] });
    return session.commit();
  });

  let revision: typeof first | null = first;
  const sources: string[] = [];
  const service = new FirstRunSkills({ ...f, fetchCommit: async () => {
    if (revision === null) throw new Error('GitHub unavailable');
    return commits(revision);
  }, run: async (_command, args) => {
    assert.equal(args[args.indexOf('--skill') + 1], 'doyourjob');
    sources.push(args[3]!);
    writeFileSync(remote, revision?.sha ?? 'unversioned');
    return '';
  } });
  t.after(() => service.close());
  const install = async () => {
    service.install({ names: ['doyourjob', 'alpacawork-betterquality'] });
    const status = await finished(service);
    assert.deepEqual(status.job?.items.map(item => item.state), ['done', 'done']);
    assert.equal(status.skills.find(skill => skill.name === 'alpacawork-betterquality')?.installedAt, null);
    return status.skills.find(skill => skill.name === 'doyourjob')?.installedAt;
  };

  assert.equal((await service.status()).skills.find(skill => skill.name === 'doyourjob')?.installedAt, null);
  assert.equal(await install(), first.date);
  revision = next;
  assert.equal(await install(), next.date);
  assert.equal(readFileSync(remote, 'utf8'), next.sha);
  const restarted = new FirstRunSkills(f);
  assert.equal((await restarted.status()).skills.find(skill => skill.name === 'doyourjob')?.installedAt, next.date);

  revision = null;
  assert.equal(await install(), null);
  assert.deepEqual(sources, [first, next, null].map(value => 'https://github.com/alpacakit/pocket-skills.git' + (value ? `#${value.sha}` : '')));
  assert.equal(readFileSync(bundled, 'utf8'), 'bundled');
  assert.deepEqual(store.read()?.receipt, receipt);
});

test('an app update reports an unavailable version and never installs an unchanged or untracked skill', async t => {
  const f = fixture(t);
  for (const name of ['askmeclearly', 'doyourjob', 'agent-browser']) {
    mkdirSync(join(f.root, name), { recursive: true });
    writeFileSync(join(f.root, name, 'SKILL.md'), 'synthetic prior installation');
  }
  recordRepositorySkillPlacement(f.root, 'askmeclearly', { identity: repositorySkillIdentity(f.root, 'askmeclearly')!, date: first.date });
  recordRepositorySkillPlacement(f.root, 'doyourjob', { identity: repositorySkillIdentity(f.root, 'doyourjob')!, date: next.date });
  const paths: string[] = [];
  const plan = await planRepositorySkillUpdate(f.root, f.env, new RepositorySkillVersions(async url => {
    const path = new URL(String(url)).searchParams.get('path')!;
    paths.push(path);
    return path === 'skills/askmeclearly' ? new Response(null, { status: 503 }) : commits(next);
  }));
  assert.deepEqual(paths.sort(), ['skills/askmeclearly', 'skills/doyourjob']);
  assert.deepEqual(plan.map(({ name, revision }) => ({ name, revision })), [{ name: 'askmeclearly', revision: null }]);

  const service = new FirstRunSkills({ ...f, run: async () => assert.fail('No reviewed revision may be installed') });
  const operationId = randomUUID();
  await service.updateRepositories(operationId, plan);
  const status = await new FirstRunSkills(f).status();
  assert.deepEqual(status.repositoryUpdateFailures, [{ name: 'askmeclearly', state: 'failed', reason: 'unreachable' }]);
  assert.equal(status.skills.find(item => item.name === 'askmeclearly')?.installedAt, first.date);
  assert.equal(readFileSync(join(f.root, 'askmeclearly', 'SKILL.md'), 'utf8'), 'synthetic prior installation');
});

test('the automatic update preserves a replacement before review and edits to helpers during acquisition', async t => {
  const f = fixture(t);
  for (const name of ['askmeclearly', 'doyourjob'] as const) {
    mkdirSync(join(f.root, name), { recursive: true });
    writeFileSync(join(f.root, name, 'SKILL.md'), 'previous installation');
    writeFileSync(join(f.root, name, 'helper.md'), 'previous helper');
    recordRepositorySkillPlacement(f.root, name, { identity: repositorySkillIdentity(f.root, name)!, date: first.date });
  }
  rmSync(join(f.root, 'askmeclearly'), { recursive: true });
  mkdirSync(join(f.root, 'askmeclearly'));
  writeFileSync(join(f.root, 'askmeclearly', 'SKILL.md'), 'manual replacement');
  const plan = await planRepositorySkillUpdate(f.root, f.env, new RepositorySkillVersions(async () => commits(next)));
  assert.deepEqual(plan.map(item => item.name), ['doyourjob']);
  let acquired = false;
  const service = new FirstRunSkills({ ...f, run: async (_command, args, { cwd }) => {
    acquired = true;
    assert.ok(cwd);
    assert.ok(!args.includes('--global'));
    const staged = join(cwd, '.agents', 'skills', 'doyourjob');
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, 'SKILL.md'), 'new downloaded skill');
    writeFileSync(join(f.root, 'doyourjob', 'helper.md'), 'manual edit');
    return '';
  } });
  await service.updateRepositories(randomUUID(), plan);
  assert.ok(acquired);
  assert.equal(readFileSync(join(f.root, 'askmeclearly', 'SKILL.md'), 'utf8'), 'manual replacement');
  assert.equal(readFileSync(join(f.root, 'doyourjob', 'SKILL.md'), 'utf8'), 'previous installation');
  assert.equal(readFileSync(join(f.root, 'doyourjob', 'helper.md'), 'utf8'), 'manual edit');
  assert.deepEqual((await service.status()).repositoryUpdateFailures?.map(item => item.name), ['doyourjob']);
});

test('an old version record alone never adopts a manually installed copy', async t => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'doyourjob'), { recursive: true });
  writeFileSync(join(f.root, 'doyourjob', 'SKILL.md'), 'installed manually from the same repository');
  mkdirSync(join(f.root, '.alpacawork'));
  writeFileSync(join(f.root, '.alpacawork', 'repository-skill-versions.json'), JSON.stringify({ doyourjob: first.date }));
  const remote = new RepositorySkillVersions(async () => assert.fail('An unverified placement does not require GitHub'));
  assert.deepEqual(await planRepositorySkillUpdate(f.root, f.env, remote), []);
  assert.equal((await new FirstRunSkills(f).status()).skills.find(skill => skill.name === 'doyourjob')?.installedAt, first.date);
});

for (const fault of ['replacement at exchange', 'sync failure after exchange', 'replacement before rollback'] as const) {
  test(`an app skill update preserves the prior tree on ${fault}`, async t => {
    const f = fixture(t), name = 'doyourjob';
    const directory = join(f.root, name), file = join(directory, 'SKILL.md');
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, 'previous managed skill');
    recordRepositorySkillPlacement(f.root, name, { identity: repositorySkillIdentity(f.root, name)!, date: first.date });
    const plan = await planRepositorySkillUpdate(f.root, f.env, new RepositorySkillVersions(async () => commits(next)));
    assert.equal(plan.length, 1);

    let injected = false;
    const service = new FirstRunSkills({ ...f, run: async (_command, _args, { cwd }) => {
      const staged = join(cwd!, '.agents', 'skills', name);
      mkdirSync(staged, { recursive: true });
      writeFileSync(join(staged, 'SKILL.md'), 'next managed skill');
      if (fault === 'replacement at exchange') {
        const original = fs.lstatSync;
        t.mock.method(fs, 'lstatSync', (...args: Parameters<typeof original>) => {
          const stat = original(...args);
          if (!injected && args[0] === file && args[1]?.bigint) {
            injected = true;
            renameSync(directory, join(f.home, 'removed-by-user'));
            mkdirSync(directory);
            writeFileSync(file, 'manual replacement');
          }
          return stat;
        });
      } else {
        const original = fs.fsyncSync;
        t.mock.method(fs, 'fsyncSync', (fd: number) => {
          if (!injected && readFileSync(file, 'utf8') === 'next managed skill') {
            injected = true;
            if (fault === 'replacement before rollback') writeFileSync(file, 'manual replacement');
            throw Object.assign(new Error('Injected disk sync failure'), { code: 'EIO' });
          }
          return original(fd);
        });
      }
      syncBuiltinESMExports();
      return '';
    } });
    try {
      await service.updateRepositories(randomUUID(), plan);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.ok(injected);
    const replaced = fault !== 'sync failure after exchange';
    assert.equal(readFileSync(file, 'utf8'), replaced ? 'manual replacement' : 'previous managed skill');
    const status = await service.status();
    assert.equal(status.skills.find(item => item.name === name)?.installedAt, replaced ? null : first.date);
    assert.deepEqual(status.repositoryUpdateFailures?.map(item => item.name), [name]);
    if (fault === 'replacement before rollback') {
      const parent = join(f.home, '.agents');
      const retained = readdirSync(parent).find(entry => entry.startsWith('.alpacawork-repository-skill-'));
      assert.ok(retained);
      assert.equal(readFileSync(join(parent, retained, '.agents', 'skills', name, 'SKILL.md'), 'utf8'), 'previous managed skill');
      assert.ok(status.repositoryUpdateFailures?.[0]?.detail?.includes(retained));
    }
  });
}

for (const outcome of ['complete the update', 'restore the manual tree', 'allow retry after the manual tree is moved'] as const) {
  test(`an interrupted app skill exchange can ${outcome}`, async t => {
    const moveRetained = outcome === 'allow retry after the manual tree is moved';
    if (moveRetained && process.getuid?.() === 0) return t.skip('The filesystem must enforce directory permissions');
    const manualReplacement = outcome !== 'complete the update';
    const f = fixture(t), name = 'doyourjob', operationId = randomUUID();
    const directory = join(f.root, name), file = join(directory, 'SKILL.md');
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, 'previous managed skill');
    recordRepositorySkillPlacement(f.root, name, { identity: repositorySkillIdentity(f.root, name)!, date: first.date });
    const plan = await planRepositorySkillUpdate(f.root, f.env, new RepositorySkillVersions(async () => commits(next)));
    assert.equal(plan.length, 1);

    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { dirname, join } from 'node:path';
      import { FirstRunSkills } from '@alpacawork/backend/test-dist/installation/first-run-skills.js';

      const { f, name, directory, file, operationId, plan, manualReplacement } = JSON.parse(process.argv[1]);
      const service = new FirstRunSkills({ ...f, run: async (_command, _args, { cwd }) => {
        const staged = join(cwd, '.agents', 'skills', name);
        fs.mkdirSync(staged, { recursive: true });
        fs.writeFileSync(join(staged, 'SKILL.md'), 'downloaded skill');
        const lstat = fs.lstatSync;
        let replaced = false;
        fs.lstatSync = (path, options) => {
          if (path === directory && fs.readFileSync(file, 'utf8') === 'downloaded skill') process.exit(49);
          const stat = lstat(path, options);
          if (manualReplacement && !replaced && path === file && options?.bigint) {
            replaced = true;
            fs.renameSync(directory, join(f.home, 'removed-by-user'));
            fs.mkdirSync(directory);
            fs.writeFileSync(file, 'manual replacement');
            fs.writeFileSync(join(directory, 'helper.md'), 'manual helper');
          }
          return stat;
        };
        syncBuiltinESMExports();
        return '';
      } });
      await service.updateRepositories(operationId, plan);
    `, JSON.stringify({ f, name, directory, file, operationId, plan, manualReplacement })],
    { encoding: 'utf8', timeout: 15_000 });
    assert.equal(child.status, 49, child.stderr || child.error?.message);
    assert.equal(readFileSync(file, 'utf8'), 'downloaded skill');

    const restarted = new FirstRunSkills({ ...f, run: async () => assert.fail('Recovery should reuse the staged download') });
    if (moveRetained) chmodSync(f.root, 0o555);
    try {
      await restarted.updateRepositories(operationId, plan);
    } finally {
      if (moveRetained) chmodSync(f.root, 0o700);
    }
    const status = await restarted.status();
    if (moveRetained) {
      const displaced = readdirSync(join(f.home, '.agents')).find(entry => entry.startsWith('.alpacawork-repository-skill-'));
      assert.ok(displaced);
      const retained = join(f.home, '.agents', displaced, '.agents', 'skills', name);
      assert.match(status.repositoryUpdateFailures?.[0]?.detail ?? '', /A skill tree was preserved at /);
      assert.ok(status.repositoryUpdateFailures?.[0]?.detail?.includes(retained));
      const backup = join(dirname(retained), `${name}-backup`);
      renameSync(retained, backup);

      const retry = new FirstRunSkills({ ...f, fetchCommit: async () => commits(next), run: async () => {
        assert.equal(readFileSync(file, 'utf8'), 'downloaded skill');
        writeFileSync(file, 'explicit update');
        return '';
      } });
      retry.install({ names: [name] });
      const retried = await finished(retry);
      assert.equal(retried.job?.items[0]?.state, 'done');
      assert.equal(retried.repositoryUpdateFailures, undefined);
      assert.equal(readFileSync(file, 'utf8'), 'explicit update');
      assert.equal(readFileSync(join(backup, 'SKILL.md'), 'utf8'), 'manual replacement');
      assert.equal(readFileSync(join(backup, 'helper.md'), 'utf8'), 'manual helper');
      return;
    }
    assert.equal(readFileSync(file, 'utf8'), manualReplacement ? 'manual replacement' : 'downloaded skill');
    assert.equal(status.skills.find(item => item.name === name)?.installedAt, manualReplacement ? null : next.date);
    assert.deepEqual(status.repositoryUpdateFailures?.map(item => item.name), manualReplacement ? [name] : undefined);
    assert.equal(readdirSync(join(f.home, '.agents')).some(entry => entry.startsWith('.alpacawork-repository-skill-')), false);
  });
}
