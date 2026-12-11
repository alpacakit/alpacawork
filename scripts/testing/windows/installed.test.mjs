import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { platform } from './dist/index.js';

const exec = promisify(execFile);
const files = process.env.ALPACAWORK_WINDOWS_TEST_PACKAGES;
const fixture = version => JSON.parse(readFileSync(join(files, version + '.json'), 'utf8'));
const check = async (read, label, timeout = 25_000) => {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  assert.fail('Timed out: ' + label);
};
const json = path => JSON.parse(readFileSync(path, 'utf8'));

test('the npm-installed Windows commands manage a server, Runs and releases', async t => {
  const root = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'package-'));
  const home = join(root, 'home'), prefix = join(root, 'prefix'), tools = join(root, 'agent');
  const config = join(home, '.config'), services = join(config, 'alpacawork', 'services');
  const recordPath = join(config, 'alpacawork', 'installation.json'), receipt = join(root, 'agent.json');
  const shim = join(prefix, 'alpacawork.cmd'), node = dirname(process.execPath);
  const cache = join(root, 'npm-cache');
  const releasesDirectory = join(root, 'releases');
  const releasesLink = join(root, 'linked releases');
  platform.user.createPrivateDirectory(releasesDirectory);
  platform.files.linkDirectory(releasesDirectory, releasesLink);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:ALPACAWORK_|XDG_|NPM_CONFIG_|PATH$)/i.test(key)));
  Object.assign(env, platform.user.homeEnvironment(home), {
    PATH: [node, tools, prefix, platform.commands.path(process.env)].join(';'),
    NPM_CONFIG_CACHE: cache,
    LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming'),
  });
  for (const path of [home, tools, env.LOCALAPPDATA, env.APPDATA]) mkdirSync(path, { recursive: true });
  const agent = join(import.meta.dirname, 'installed-agent.mjs');
  writeFileSync(join(tools, 'claude.cmd'), `@"${process.execPath}" "${agent}" "${receipt}" %*\r\n`);

  // The cmd.exe branch is intentional: exercise the shim that npm actually installs.
  const command = async (args, extra = {}, timeout = 60_000) => {
    console.log('alpacawork', args.slice(0, 2).join(' '));
    assert(args.every(arg => !/[%!"\r\n]/.test(arg)));
    const line = '"' + [shim, ...args].map(arg => '"' + arg + '"').join(' ') + '"';
    return exec(process.env.ComSpec, ['/d', '/v:off', '/s', '/c', line], {
      cwd: root, env: { ...env, ...extra }, windowsHide: true, windowsVerbatimArguments: true, timeout,
    });
  };
  const body = async (...args) => JSON.parse((await command(args)).stdout);
  const original = fixture('0.0.1'), update = fixture('0.0.2'), name = update.manifest.name;
  const releases = [original, update];
  const registry = createServer((req, res) => {
    if (req.url === '/' + name) {
      const versions = Object.fromEntries(releases.map(release => {
        const dist = { tarball: `${registryUrl}tarballs/${release.file}`, integrity: release.integrity };
        return [release.manifest.version, { ...release.manifest, dist }];
      }));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ name, 'dist-tags': { latest: update.manifest.version }, versions }));
      return;
    }
    const release = releases.find(release => req.url === `/tarballs/${release.file}`);
    if (release) createReadStream(join(files, release.file)).pipe(res);
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise((resolve, reject) => { registry.once('error', reject); registry.listen(0, '127.0.0.1', resolve); });
  const registryUrl = `http://127.0.0.1:${registry.address().port}/`;
  assert(update.manifest.alpacawork.targets.length > original.manifest.alpacawork.targets.length);
  let runId, runTree = [];
  try {
    console.log('npm install: extracting the Windows runtime closure');
    await exec(process.execPath, [platform.commands.npmCli(process.execPath), 'install', '-g', '--prefix', prefix,
      '--ignore-scripts', '--offline', '--no-audit', '--no-fund', join(files, original.file)], { env, cwd: root, timeout: 180_000 });
    assert(existsSync(shim));
    const setup = ['setup', '--yes', '--lang', 'ja-JP', '--no-open', '--releases', releasesLink];
    await assert.rejects(command(['setup', '--lang', 'ja-JP', '--no-open']), error => typeof error.code === 'number' && error.code !== 0);
    assert(!existsSync(recordPath));
    await command(setup, {}, 150_000);
    const record = json(recordPath);
    assert.equal(record.owner, platform.user.owner());
    assert.equal(record.releases, platform.paths.normalize(releasesDirectory));
    for (const directory of [record.releases, record.workspace])
      assert(platform.user.owns(directory, { directory: true, private: true }));
    for (const path of [join(root, 'dev@corp', 'repository'), root.replaceAll('\\', '/') + '#main', '~\\repo']) {
      await assert.rejects(command(['deploy', path]), error =>
        error.stderr.includes('"kind":"repository_build_unsupported"'));
    }
    assert.equal(typeof record.workspace, 'string');
    assert(platform.paths.isAbsolute(record.workspace));
    const connection = () => json(join(record.workspace, '.alpacawork', 'connection.json'));
    const identity = async () => {
      try {
        const res = await fetch(new URL('api/identity', connection().url), { signal: AbortSignal.timeout(1500) });
        return res.ok ? await res.json() : false;
      } catch { return false; }
    };
    const initial = await check(identity, 'initial identity');
    assert.equal(initial.root, record.workspace);
    assert.equal(initial.generation, connection().generation);
    assert.equal(new URL(connection().url).hostname, '127.0.0.1');
    await command(setup, {}, 150_000);
    assert.deepEqual(json(recordPath), record);
    assert.deepEqual(await check(identity, 'identity after repeating setup'), initial);
    await assert.rejects(command([...setup, '--port', '99999']), error => typeof error.code === 'number' && error.code !== 0);
    assert.deepEqual(json(recordPath), record);

    const project = (await body('task', 'new', '--kind', 'project', '--parent', 'none', '--title', 'Windows fixture',
      '--op-id', randomUUID())).task;
    const git = async (...args) => {
      const plan = platform.commands.plan('git', args, env, root);
      await exec(plan.command, plan.args, { ...plan, cwd: root, timeout: 5000 });
    };
    await git('init', '-q');
    const diffFixture = join(root, 'synthetic.txt');
    for (const version of ['before', 'after']) {
      writeFileSync(diffFixture, version + '\n');
      await git('add', 'synthetic.txt');
      await git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', version);
    }
    const report = join(root, 'diff-report.md');
    writeFileSync(report, '`git diff HEAD~1..HEAD`\n');
    const comment = JSON.parse((await command(['task', 'comment', '--task', project.id, '--title', 'Synthetic diff',
      '--description-file', report, '--expected-task-hash', project.hash, '--op-id', randomUUID()],
    { git_dir: join(root, 'wrong-directory') })).stdout);
    assert.equal(comment.diffs?.length, 1);
    assert.equal(comment.diffs[0].files, 1);
    const task = (await body('task', 'new', '--parent', project.id, '--title', 'Hold a synthetic Run',
      '--op-id', randomUUID())).task;
    const assigned = await body('agent', 'assign', '--task', task.id, '--role', 'responsible', '--profile', 'claude',
      '--expected-task-hash', task.hash, '--op-id', randomUUID());
    const instructions = join(root, 'instruction.md');
    writeFileSync(instructions, 'Keep the synthetic process tree alive.\n');
    runId = (await body('task', 'request', '--task', task.id, '--instruction-file', instructions,
      '--expected-task-hash', assigned.task.hash, '--expected-placement-revision', String(assigned.agent.placement.revision),
      '--op-id', randomUUID())).outcome.request.runId;
    const { path, pids } = await check(() => existsSync(receipt) && json(receipt), 'agent PATH and child/grandchild receipt');
    assert(platform.paths.same(path.split(';')[0], node), path);
    const manager = await check(() => platform.run.processes().find(process =>
      process.command.includes('run-manager.js') && process.command.includes(record.workspace) &&
      process.command.includes(runId)), 'Run manager published');
    runTree = [...pids, manager.pid].map(pid => [pid, platform.run.started(pid)]);
    assert(runTree.every(([, birth]) => birth));
    await assert.rejects(command(['uninstall', '--yes']), error =>
      typeof error.code === 'number' && error.code !== 0 && error.stderr.includes('"code":"conflict"'));
    assert.deepEqual(await check(identity, 'serve still running after refusing uninstall'), initial);
    await command(['stop']);
    await check(async () => !(await identity()), 'serve stopped');
    assert(runTree.every(([pid, birth]) => platform.run.started(pid) === birth));
    await command(['start']);
    const restarted = await check(identity, 'serve restarted');
    assert.equal(restarted.root, record.workspace);
    assert.notEqual(restarted.generation, initial.generation);
    await body('run', 'stop', '--run', runId, '--op-id', randomUUID());
    await check(() => runTree.every(([pid, birth]) => platform.run.started(pid) !== birth), 'Run tree fully stopped');
    runId = undefined;

    const deploy = async version => {
      const args = ['deploy', `npm:${name}@${version}`], npmEnv = { NPM_CONFIG_REGISTRY: registryUrl };
      const preview = JSON.parse((await command(args, npmEnv)).stdout);
      assert.equal(preview.installed, false);
      assert.equal(typeof preview.confirm, 'string');
      const installed = JSON.parse((await command([...args, '--confirm', preview.confirm], npmEnv, 320_000)).stdout);
      assert.equal(installed.installed, true);
      assert.equal((await command(['--version'])).stdout.trim(), version);
      assert.equal((await check(identity, `serve running on ${version}`)).root, record.workspace);
    };
    await deploy(update.manifest.version);
    // A completed deploy has placed managed skills. Return by deploying the prior version and its skills together.
    await deploy(original.manifest.version);

    const release = ['backend', '--workspace', record.workspace, 'release'];
    const retired = join(record.releases, 'e'.repeat(40)), web = join(retired, 'apps', 'backend', 'public');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(retired, 'SOURCE'), 'e'.repeat(40) + '\n');
    writeFileSync(join(web, 'asset-manifest.json'), JSON.stringify({ 'index.html': { file: 'assets/retired.js' } }));
    writeFileSync(join(web, 'index.html'), '<script src="/assets/retired.js"></script>');
    const prune = [...release, 'prune', '--releases', record.releases, '--keep', '0'];
    const reference = join(retired, 'fixture.js');
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 100)', reference],
      { stdio: 'ignore', env, cwd: root, windowsHide: true });
    try {
      await once(holder, 'spawn');
      await check(() => platform.run.processes().some(row => row.pid === holder.pid && row.command.includes(reference)),
        'live process refers to the retired release');
      assert.deepEqual(JSON.parse((await command(prune)).stdout).removed, []);
      assert(existsSync(retired), 'The retired release is still in use');
    } finally {
      if (holder.exitCode === null && holder.signalCode === null && holder.pid) {
        const exited = once(holder, 'exit');
        holder.kill();
        await exited;
      }
    }
    const pruned = await command(prune);
    if (existsSync(retired)) {
      t.diagnostic(pruned.stdout + pruned.stderr);
      t.diagnostic(JSON.stringify(await body(...release, 'status', '--releases', record.releases)));
      for (const { pid } of platform.run.processes().filter(process => process.unreadable)) {
        const image = await exec('tasklist.exe', ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh']);
        t.diagnostic(`Unreadable process ${pid}: ${image.stdout.trim()}`);
      }
    }
    assert(!existsSync(retired), 'Unused retired release still exists');

    assert(platform.service.known(record.service.name));
    assert(readdirSync(services).some(file => file.endsWith('.mjs')));
    await command(['uninstall', '--yes']);
    assert(!platform.service.known(record.service.name));
    assert(!existsSync(services) || !readdirSync(services).some(file => file.endsWith('.mjs')));
  } catch (error) {
    if (error.stdout) t.diagnostic(error.stdout);
    if (error.stderr) t.diagnostic(error.stderr);
    const npmLogs = join(cache, '_logs');
    if (existsSync(npmLogs)) {
      const latest = readdirSync(npmLogs).filter(name => name.endsWith('.log')).sort().at(-1);
      if (latest) t.diagnostic(readFileSync(join(npmLogs, latest), 'utf8').slice(-5000));
    }
    if (existsSync(services)) for (const file of readdirSync(services).filter(name => name.endsWith('.log')))
      t.diagnostic(readFileSync(join(services, file), 'utf8').slice(-16000));
    throw error;
  } finally {
    registry.closeAllConnections();
    registry.close();
    if (existsSync(recordPath)) {
      if (runId) {
        await command(['start']).catch(() => {});
        await command(['run', 'stop', '--run', runId, '--op-id', randomUUID()]).catch(() => {});
        await check(() => runTree.every(([pid, birth]) => platform.run.started(pid) !== birth), 'fixture process cleanup').catch(() => {});
      }
      await command(['stop']).catch(() => {});
      await command(['uninstall', '--yes']).catch(() => {});
    }
  }
});
