// Install the package and, with it, the server on this PC. Take them away in every way a person can, and check each
// time that nothing but the data is left.
// It changes the real home and the installed programs: run it only on a machine that is thrown away afterwards.
// Usage: node uninstall.mjs <folder with the package> <server package.tgz> <evidence folder>
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { connectionPath } from '@alpacawork/contract/connection';
import { installationPath } from '@alpacawork/core/installation-path';
import { platform, productFolders } from '@alpacawork/core/platform';
import { startApp, until } from './app.mjs';

assert(process.env.CI, 'This removes the alpacawork of whoever runs it');
const [packages, serverPackage, evidence] = process.argv.slice(2).map(path => resolve(path));
const env = { ...process.env, ALPACAWORK_DESKTOP_PACKAGE: serverPackage };
const home = homedir(), folders = productFolders(env);
mkdirSync(evidence, { recursive: true });

const run = async (command, ...args) => (await promisify(execFile)(command, args, { env, timeout: 180_000 })).stdout.trim();
// An error stops the script. Without the last line, a search that found nothing would end it as a failure.
const powershell = script => run('powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'\n${script}\nexit 0`);
const packageFile = extension => join(packages, readdirSync(packages).find(name => name.endsWith(extension)));
const readServer = () => JSON.parse(readFileSync(connectionPath(JSON.parse(readFileSync(installationPath(env), 'utf8')).workspace), 'utf8'));

/** The app as Windows lists it among the installed apps. */
const registered = async () => JSON.parse(await powershell(`
  $app = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -like 'alpacawork*' }
  ConvertTo-Json @{ uninstall = $app.UninstallString; quiet = $app.QuietUninstallString; icon = $app.DisplayIcon }`));
/** Press a button in a window of the app that the Windows uninstaller opened. */
const press = name => until(`the "${name}" button`, async () => await powershell(`
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $automation = [Windows.Automation.AutomationElement]
  $button = New-Object Windows.Automation.AndCondition(
    (New-Object Windows.Automation.PropertyCondition($automation::ControlTypeProperty, [Windows.Automation.ControlType]::Button)),
    (New-Object Windows.Automation.PropertyCondition($automation::NameProperty, '${name}')))
  foreach ($process in Get-Process alpacawork -ErrorAction SilentlyContinue) {
    $owned = New-Object Windows.Automation.PropertyCondition($automation::ProcessIdProperty, $process.Id)
    foreach ($window in $automation::RootElement.FindAll('Children', $owned)) {
      $found = $window.FindFirst('Descendants', $button)
      if ($found) { $found.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); 'pressed'; exit }
    }
  }`) === 'pressed', 90_000);
const command = line => powershell(`Start-Process -FilePath cmd.exe -WindowStyle Hidden -ArgumentList '/s /c "${line.replaceAll("'", "''")}"'`);

const hosts = {
  linux: {
    executable: async () => '/opt/alpacawork/alpacawork-desktop',
    resources: 'resources',
    async install() {
      await run('sudo', 'apt-get', 'install', '--yes', 'pkexec', 'polkitd', packageFile('.deb'));
      // Nobody is there to type the administrator's password that the app asks for.
      // The polkit of Ubuntu reads only ES5.
      await run('sudo', 'sh', '-c', `echo 'polkit.addRule(function (action) { if (action.id === "org.freedesktop.policykit.exec") return polkit.Result.YES; });' > /etc/polkit-1/rules.d/10-tests.rules`);
    },
    gone: () => !existsSync('/opt/alpacawork'),
    removals: { 'with the package manager': { act: () => run('sudo', 'apt-get', 'remove', '--yes', 'alpacawork-desktop'), serverAsks: true } },
  },
  darwin: {
    executable: async () => '/Applications/alpacawork.app/Contents/MacOS/alpacawork',
    resources: '../Resources',
    async install() {
      const volume = join(evidence, 'volume');
      mkdirSync(volume, { recursive: true });
      await run('hdiutil', 'attach', packageFile('.dmg'), '-nobrowse', '-readonly', '-mountpoint', volume);
      try {
        // What a person does when they drag the app onto the folder beside it.
        await run('ditto', join(volume, 'alpacawork.app'), join(volume, 'Applications', 'alpacawork.app'));
      } finally { await run('hdiutil', 'detach', volume, '-force'); }
    },
    gone: () => !existsSync('/Applications/alpacawork.app'),
    removals: { 'by moving it to the Trash': { act: () => renameSync('/Applications/alpacawork.app', join(home, '.Trash', `alpacawork-${Date.now()}.app`)), serverAsks: true } },
  },
  win32: {
    executable: async () => (await registered()).icon.replace(/,\d+$/, ''),
    resources: 'resources',
    install: () => run(packageFile('.exe'), '/S'),
    gone: async () => !(await registered()).uninstall,
    removals: {
      'from the Windows list of apps': { async act() {
        const app = await hosts.win32.executable();
        // Installing over it, as an update does, asks nothing and leaves the server alone.
        await hosts.win32.install();
        assert(existsSync(app) && existsSync(installationPath(env)), 'Installing again keeps the app and the server');

        await command((await registered()).uninstall);
        await press('Cancel');
        await until('the app to come back', async () => await powershell(
          `(Get-CimInstance Win32_Process -Filter "Name='alpacawork.exe'" | Where-Object { $_.CommandLine -notlike '*--uninstall*' -and $_.CommandLine -notlike '*--type=*' } | Measure-Object).Count`) === '1');
        await powershell('Get-Process alpacawork | Stop-Process -Force');
        assert(existsSync(app) && existsSync(installationPath(env)), 'Cancel keeps the app and the server');

        await command((await registered()).uninstall);
        await press('Uninstall');
        // Something still reads a file of the app as it goes: a process that is closing, or a virus scanner.
        const reader = spawn('powershell.exe', ['-NoProfile', '-Command',
          `$file = [IO.File]::Open('${join(dirname(app), 'LICENSES.chromium.html')}', 'Open', 'Read', 'Read'); 'reading'; Start-Sleep 120`], { stdio: ['ignore', 'pipe', 'inherit'] });
        try {
          assert.match(String((await once(reader.stdout, 'data'))[0]), /reading/);
          await press('Close');
          await until('the uninstaller to start removing files', () => !existsSync(app), 30_000);
          await setTimeout(2_000);
        } finally { reader.kill(); }
      } },
      'with nobody there to answer': { act: async () => command((await registered()).quiet) },
    },
  },
};
const host = hosts[process.platform];

/** Files and folders named after alpacawork in the home, apart from where the tests and the Trash are. */
function named() {
  const found = [], skip = [process.cwd(), process.env.RUNNER_TEMP, process.env.RUNNER_WORKSPACE, join(home, '.Trash')]
    .filter(Boolean).map(path => resolve(path));
  const inside = (path, folder) => path === folder || path.startsWith(folder + sep);
  (function look(folder) {
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (skip.some(at => inside(path, at))) continue;
      if (/alpacawork|alpacakit/i.test(entry.name)) found.push(relative(home, path));
      else if (entry.isDirectory()) look(path);
    }
  })(home);
  return found;
}
const before = new Set(named());
const left = () => named().filter(path => !before.has(path));

/** The app and the server it installed, as a new user gets them. */
async function installBoth() {
  await host.install();
  const executable = await host.executable();
  const [, updater] = /^updaterCacheDirName: '?([^'\r\n]+)/m.exec(readFileSync(resolve(dirname(executable), host.resources, 'app-update.yml'), 'utf8'));
  assert(platform.paths.desktopAppFiles(env).some(path => basename(path) === updater), `${updater} is removed with the app`);
  const app = await startApp(executable, [], env);
  try {
    const setup = await app.page(/\/index\.html/);
    await setup.shown('#local');
    await setup.click('#local');
    setup.close();
    await app.page(/^http:\/\/127\.0\.0\.1/, 420_000);
    return app;
  } catch (error) {
    await app.stop();
    throw error;
  }
}

const serverStopped = url => until('the server to stop', () => fetch(new URL('/api/identity', url)).then(() => false, () => true));

async function check(name, data) {
  await until(`nothing but ${data || 'an empty home'} to be left`, async () => await host.gone() && left().join() === data, 90_000)
    .catch(error => { throw new Error(`${name}: ${error.message}. In the home: ${left().join(', ')}`); });
  console.log(`Uninstalled ${name}: ${data ? 'only the data is left' : 'nothing is left'}.`);
}
const workspace = 'alpacawork';

async function fromTheApp() {
  const app = await installBoth();
  try {
    const { url } = readServer();
    const server = await app.page(/^http:\/\/127\.0\.0\.1/);
    // The app answers only the window it shows, which the page becomes a moment after it has loaded.
    await until('the uninstall window', async () => {
      await server.evaluate('window.alpacaworkDesktop?.openUninstall().catch(() => {})');
      return (await app.pages()).some(({ url }) => /\/uninstall\.html/.test(url));
    });
    server.close();
    const page = await app.page(/\/uninstall\.html/);
    await page.shown('#delete-data');
    writeFileSync(join(evidence, 'confirm.png'), await page.screenshot());
    await page.click('#uninstall');
    await until('the uninstall to end', () => page.evaluate('["done", "blocked"].some(id => !document.getElementById(id).hidden)'), 120_000);
    writeFileSync(join(evidence, 'done.png'), await page.screenshot());
    assert(await page.evaluate('!document.querySelector("#done").hidden && document.querySelector("#app-stays").hidden'), 'The app and the server were removed');
    await serverStopped(url);
    await page.click('#done [data-close]').catch(() => {});
    await app.exited;
  } finally { await app.stop(); }
  await check('from the app', workspace);
}

async function fromOutside(name, { act, serverAsks }) {
  const app = await installBoth();
  await app.stop();
  const { url } = readServer();
  await act();
  if (!serverAsks) {
    await serverStopped(url);
    return check(name, workspace);
  }
  const at = new URL('/api/desktop-removed', url), headers = { 'sec-fetch-site': 'same-origin', origin: new URL(url).origin, 'content-type': 'application/json' };
  await until('the server to ask', async () => (await (await fetch(at, { headers })).json()).state === 'asking', 60_000);
  const answered = await fetch(at, { method: 'POST', headers, body: JSON.stringify({ answer: 'remove', deleteData: true, stopAgents: false }) });
  assert.deepEqual(await answered.json(), { state: 'removing' });
  await serverStopped(url);
  return check(name, '');
}

try {
  await fromTheApp();
  for (const [name, removal] of Object.entries(host.removals)) await fromOutside(name, removal);
} catch (error) {
  for (const log of ['desktop.log', 'install.log', 'uninstall.log']) {
    const path = join(folders.desktop, log);
    if (existsSync(path)) copyFileSync(path, join(evidence, log));
  }
  throw error;
}
