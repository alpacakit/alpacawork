/**
 * The way out: take off this PC what setup put on it, and keep the data folder unless the person gives it up too. It is
 * the one list of what goes: a person's terminal, the desktop app and the server's own page all run this command.
 * It runs from the package that owns the `alpacawork` command and reads no code from the installed release,
 * so a broken or missing release cannot stop it. Each thing is found by its own evidence on disk, and the
 * installation record goes last, so a run that stopped part-way is finished by running it again.
 * A data folder that stays outranks completeness: a folder that is the data folder, or contains it, is never removed,
 * and neither is the record that names it, so every later run protects it the same way.
 */
import { uiLocaleFromEnvironment } from '@alpacawork/core/ui-language';
import { lstatSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { localCaller } from '@alpacawork/contract/access-boundaries';
import { hasCode, platform, Problem, PROBLEM_CODE, productFolders, redactSecrets, serviceForHost, type ProblemReason, type ServiceDefinition, type ServiceObservation } from '@alpacawork/core';
import { desktopAppLeftovers, removeDesktopAppLeftovers } from '@alpacawork/core/desktop-app';
import { controlDatabasePath } from '@alpacawork/db';
import { META_DIRECTORY, WORKSPACE_MARKER } from '@alpacawork/raw';
import { processDescendants } from '@alpacawork/core/posix-process';
import { installationPath } from '@alpacawork/core/installation-path';
import { InstalledSkillsStore, SkillsRefused, skillsReceiptDirectory } from '@alpacawork/core/installed-skills';
import { serverText, type ServerText } from '@alpacawork/i18n/server';
import { backendEntry } from '../app-paths.js';
import { releasesEntries, tryHoldReleases, users } from '../release/layout.js';
import { isRunUnit } from '../runs/process-unit.js';
import { defaultWorkspace, inspectWorkspace, userHome } from '../workspace.js';
import { confirmUninstall, displayInstallationPath, uninstallKeptRows, type InstallationTerminal,
  type RefusedInstallation, type UninstallKept, type UninstallRemoval } from './confirmation.js';
import { DEFAULT_SERVICE_NAME, serviceDefinition, installationSkillsRoot, underSudo } from './setup.js';
import { inspectAgentSkillLinks, syncAgentSkillLinks } from './agent-skill-links.js';
import { skillStage } from './skills.js';
import { InstallationStore, type Installation } from './store.js';
import { assertFinishedJournalRemoval, removeFinishedJournal } from '../release/journal.js';

type Env = Readonly<Record<string, string | undefined>>;
export type UninstallRequest = {
  env: Env; explicit?: string; yes?: boolean;
  /** Also remove the recorded data folder, with every file in it. */
  deleteData?: boolean;
  /** End the agents still working instead of refusing. An update is never ended. */
  stopAgents?: boolean;
  /** The desktop app is gone, or about to be: also remove what it leaves, its Node.js included. */
  deleteAppLeftovers?: boolean;
};
type Refuse = (line: string, options?: { code?: Problem['code']; reason?: ProblemReason }) => never;
type UninstallResult = { uninstalled: true } | { uninstalled: false; reason: 'nothing_to_remove' | RefusedInstallation['reason'] };
type Step = UninstallRemoval & { run: () => void | Promise<void> };

const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const real = (path: string) => { try { return realpathSync(path); } catch (error) { if (hasCode(error, 'ENOENT')) return path; throw error; } };
/** A folder by what it is on disk, not by how its path is spelled: a link, or a volume that ignores case, gives one folder many names. */
const identity = (path: string): string | null => {
  const info = statSync(path, { throwIfNoEntry: false, bigint: true });
  return info ? `${info.dev}:${info.ino}` : null;
};
/** `path` and every folder above it, both as the path is written and as its links resolve. */
function selfAndAbove(path: string): Set<string> {
  const found = new Set<string>();
  for (const start of new Set([path, real(path)]))
    for (let at = start; ; at = dirname(at)) {
      const id = identity(at);
      if (id) found.add(id);
      if (dirname(at) === at) break;
    }
  return found;
}
const removeIfEmpty = (folder: string) => {
  try { rmdirSync(folder); } catch (error) { if (!['ENOTEMPTY', 'ENOENT', 'ENOTDIR'].some(code => hasCode(error, code))) throw error; }
};
const failure = (cause: unknown) => displayInstallationPath(redactSecrets(cause instanceof Error ? cause.message : String(cause)));

/** What the service adapters do, as commands for a person when uninstall cannot do it for them. */
export function serviceRemovalCommands(name: string, env: Env, host?: string): string {
  return serviceForHost(host).guidance(name, env, value => displayInstallationPath(value) === value
    ? platform.commands.quote(value) : displayInstallationPath(value)).remove;
}
/**
 * What to ask the service adapter when no record describes a registration: the default name in this HOME.
 * A definition file or a loaded job under that name answers `conflict`, an unreachable manager `unavailable`;
 * only `absent` says nothing will start at the next login.
 */
export function defaultServiceDefinition(env: Env): ServiceDefinition {
  const home = userHome(env);
  return { name: DEFAULT_SERVICE_NAME, executable: process.execPath, args: [], workingDirectory: home,
    environment: { HOME: home } };
}
/** What the person is told is `line`; the error itself only stops the remaining steps. */
class ServiceLeft extends Error { constructor(readonly line: string) { super('Auto-start registration was not fully removed'); } }
/** The registration goes first or nothing goes: one left behind would start, at every login, files that are no longer there. */
function serviceStep(recorded: ServiceDefinition | null, env: Env, t: ServerText, refuse: Refuse): Step[] {
  const definition = recorded ?? defaultServiceDefinition(env), name = displayInstallationPath(definition.name);
  const commands = serviceRemovalCommands(definition.name, env), alreadyGone = t('server:uninstall.alreadyGone');
  const blocked = (why: string) => refuse(t('server:uninstall.service.blocked', { why, alreadyGone, commands }));
  let state: ServiceObservation['state'];
  try { state = platform.service.observe(definition).state; }
  catch (cause) { return blocked(t('server:uninstall.service.uninspectable', { name, failure: failure(cause) })); }
  if (state === 'absent') return [];
  // The commands above need the same manager, so they are not offered here.
  if (state === 'unavailable') return refuse(t('server:uninstall.service.unavailable', { name }));
  // The adapters remove only a registration they can compare with its recorded definition.
  if (!recorded) return blocked(t('server:uninstall.service.unrecorded', { name }));
  if (state === 'conflict') return blocked(t('server:uninstall.service.conflict', { name }));
  return [{ kind: 'service', subject: `${platform.service.manager}: ${definition.name}`, run: () => {
    let fault = '';
    try { if (platform.service.stop(recorded) && platform.service.unregister(recorded)) return; }
    catch (cause) { fault = `: ${failure(cause)}`; }
    // What counts is what is there now, whatever the calls reported.
    try { if (platform.service.observe(recorded).state === 'absent') return; } catch { /* Unknown is not gone. */ }
    throw new ServiceLeft(t('server:uninstall.service.left', { name, fault, alreadyGone, commands }));
  } }];
}

/** A record that exists is the only thing that names the data folder, the releases folder and the registration. */
function unreadableRecord(path: string, env: Env, t: ServerText): string {
  const show = displayInstallationPath, folders = productFolders(env);
  return t('server:uninstall.unreadableRecord', { path: show(path), alreadyGone: t('server:uninstall.alreadyGone'),
    commands: serviceRemovalCommands(DEFAULT_SERVICE_NAME, env), releases: show(folders.releases), state: show(folders.state),
    receipt: show(join(skillsReceiptDirectory(installationSkillsRoot(env)), 'installed.json')), config: show(folders.config) });
}

/** The file by which the folder a record names is alpacawork's data, and not one that only carries its path. */
function workspaceEvidence(folder: string): string | null {
  try {
    const { state } = inspectWorkspace(folder);
    return state === 'initialized' ? controlDatabasePath(folder) : state === 'legacy' ? join(folder, META_DIRECTORY, WORKSPACE_MARKER) : null;
  } catch (error) { if (error instanceof Problem) return null; throw error; }
}
const holdsNoFile = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).every(entry => entry.isDirectory());
/** The evidence goes after everything else, so the next run knows what a run that stopped part-way left. */
function removeWorkspace(folder: string): void {
  const place = real(folder);
  for (let last = workspaceEvidence(place); last && last !== place && platform.paths.contains(place, last); last = dirname(last))
    for (const name of readdirSync(dirname(last))) {
      const path = join(dirname(last), name);
      if (path !== last) rmSync(path, { recursive: true, force: true });
    }
  // The folder itself, and the link where the record names one.
  for (const path of new Set([place, folder])) rmSync(path, { recursive: true, force: true });
}

/** Read-only. Everything listed exists now; `keep` is what uninstall will not touch and why. */
function inspectUninstall({ env, deleteData, stopAgents, deleteAppLeftovers }: UninstallRequest, t: ServerText, refuse: Refuse) {
  const home = userHome(env), store = new InstallationStore(installationPath(env)), folders = productFolders(env), { config } = folders;
  let record: Installation | null;
  // No record file leaves the default places to look in. A record that is there but unreadable leaves nothing safe to assume.
  try { record = store.read(); }
  catch (error) { if (!(error instanceof Problem)) throw error; return refuse(unreadableRecord(store.path, env, t)); }
  const releases = record?.releases ?? folders.releases;
  // The default data folder is protected with or without a record: a recorded releases folder can be that very folder.
  // A data folder that is no longer there protects nothing, so a person who deleted it can still finish.
  const removed = deleteData && record && exists(record.workspace) ? record.workspace : null;
  if (removed && !workspaceEvidence(removed) && !holdsNoFile(removed))
    return refuse(t('server:uninstall.unknownData', { path: displayInstallationPath(removed) }));
  const data = [...(record ? [record.workspace] : []), defaultWorkspace(home)]
    .filter(folder => exists(folder) && (!removed || identity(folder) !== identity(removed)));
  const keep: UninstallKept[] = record && data.includes(record.workspace) ? [{ kind: 'data', subject: record.workspace }] : [];
  const service = record?.service ? serviceDefinition(record) : null;
  const steps = serviceStep(service, env, t, refuse);
  // Once the server is stopped it starts no other agent, and nothing has been removed under those still working.
  if (stopAgents && isFolder(releases)) steps.push({ kind: 'agents', subject: releases, run: () => endAgents(() => runningFrom(releases, null).agents) });
  let journal: { releases: string; workspace: string } | null = null;
  const aboveHome = selfAndAbove(home), aboveData = new Set(data.flatMap(folder => [...selfAndAbove(folder)]));
  const removable = (subject: string): boolean => {
    // A trailing separator makes every later call follow a link into the folder it names.
    if (resolve(subject) !== subject) throw new Problem(PROBLEM_CODE.unsafePath, `Recorded folder is not a normalized path: ${subject}`);
    const id = identity(subject);
    // Setup refuses these places; a record edited by hand must not turn a removal into the person's HOME.
    if (id && aboveHome.has(id)) throw new Problem(PROBLEM_CODE.unsafePath, `Product directory must be separate from HOME and its parents: ${subject}`);
    if (id && aboveData.has(id)) { keep.push({ kind: 'holds_data', subject }); return false; }
    return true;
  };
  const path = (kind: Step['kind'], subject: string, run: () => void = () => rmSync(subject, { recursive: true, force: true })) => {
    if (exists(subject) && removable(subject)) steps.push({ kind, subject, run });
  };

  const root = installationSkillsRoot(env);
  let receipt: ReturnType<InstalledSkillsStore['read']> | 'unreadable' = null;
  try { if (isFolder(root)) receipt = new InstalledSkillsStore(root).read(); }
  catch (error) { if (!(error instanceof SkillsRefused)) throw error; receipt = 'unreadable'; }
  // Only the receipt says which skills are alpacawork's. Without a readable one, none is removed on a guess.
  if (receipt === 'unreadable') keep.push({ kind: 'skills_unknown', subject: root });
  else {
    // The store keeps no record of local edits and setup overwrites them without a backup; removal follows the same rule.
    const names = receipt?.receipt.skills.map(skill => skill.name) ?? [];
    // Only a link that points at the managed skill goes, and it is read again at removal; anything else is the person's own.
    for (const name of names) for (const link of inspectAgentSkillLinks(root, [name], []))
      if (link.action === 'keep') steps.push({ kind: 'link', subject: link.path, run: () => syncAgentSkillLinks(root, { place: [], remove: [name] }, []) });
    for (const name of names) path('skill', join(root, name));
    path('stage', skillStage(root));
    // The receipt goes after the skills it lists, so an interrupted removal still knows which are alpacawork's.
    path('receipt', skillsReceiptDirectory(root));
  }
  path('state', folders.state);
  // Setup accepts any folder as releases, also one the person uses for other things: only alpacawork's own entries go.
  if (isFolder(releases) && removable(releases)) {
    const found = releasesEntries(releases);
    if (found.other.length) keep.push({ kind: 'not_ours', subject: releases });
    if (found.own.length || !found.other.length) {
      const place = { releases, workspace: record?.workspace ?? defaultWorkspace(home) };
      assertFinishedJournalRemoval(place);
      journal = place;
      steps.push({ kind: 'releases', subject: releases, run: () => {
        removeFinishedJournal(place);
        // Read again: the lock taken after approval is an entry too, and each is still told apart by its name.
        for (const entry of releasesEntries(releases).own) rmSync(entry, { recursive: true, force: true });
        removeIfEmpty(releases);
      } });
    }
  }
  if (removed) path('workspace', removed, () => removeWorkspace(removed));
  // Last: the record names the data folder, the releases folder and the service definition that a rerun needs.
  if (exists(config) && removable(config)) {
    if (record && keep.some(item => item.kind === 'holds_data')) {
      for (const name of readdirSync(config)) if (join(config, name) !== store.path) path('setting', join(config, name));
      keep.push({ kind: 'record', subject: store.path });
    } else steps.push({ kind: 'config', subject: config, run: () => rmSync(config, { recursive: true, force: true }) });
  }
  const leftovers = deleteAppLeftovers
    ? desktopAppLeftovers(env, keep.some(item => item.kind === 'record') ? undefined : false).filter(exists).map(subject => ({ kind: 'app_leftovers' as const, subject })) : [];
  return { steps, leftovers, keep, dataStays: data.includes(record?.workspace ?? defaultWorkspace(home)), releases, journal, service, recorded: record !== null };
}

/**
 * Agents and updates started from a release. The service adapter can identify a serve that names the real release
 * in its arguments. A Run's real path may differ from how a HOME reached through a link spells it.
 * The process that starts the agents' checks and the shell (agents/probe.ts) is not work to wait for, nor is anything
 * it started: serve keeps it, and they end with serve. `unknown` are those whose command cannot be read: they may be
 * agents, which is a reason to wait for them and none to end them.
 */
function runningFrom(releases: string, service: ServiceDefinition | null): { agents: number[]; updates: number[]; unknown: number[] } {
  const snapshot = platform.run.processes();
  const serve = service && platform.service.activeProcess?.(service);
  const processes = snapshot.filter(row => row.pid !== process.pid && row.pid !== serve);
  const agents = new Set<number>(), updates = new Set<number>(), checks = new Set<number>(), unknown = new Set<number>();
  for (const folder of [...new Set([releases, real(releases)])].filter(isFolder))
    for (const entry of readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
      const release = join(folder, entry.name), starter = backendEntry('agents/probe-process', release);
      const controller = backendEntry('release/update-controller', release);
      for (const { pid, command, unreadable } of users(release, processes, false))
        (unreadable ? unknown : platform.commands.containsPath(command, starter) ? checks : platform.commands.containsPath(command, controller) ? updates : agents).add(pid);
    }
  for (const starter of checks) for (const { pid } of processDescendants(snapshot, starter)) agents.delete(pid);
  return { agents: [...agents], updates: [...updates], unknown: [...unknown] };
}

const STOP_MS = 15_000;
/** End each agent with every process it started, what left it but stayed in its Run's unit included, and return once they have ended. */
async function endAgents(running: () => number[]): Promise<void> {
  for (const deadline = performance.now() + STOP_MS;;) {
    const pids = running();
    if (!pids.length) return;
    if (performance.now() > deadline) throw new Error(`Processes ${pids.join(', ')} are still running after they were ended`);
    for (const pid of pids) {
      const scope = platform.run.scope(pid);
      // Any other unit, a terminal's among them, holds work that is not alpacawork's.
      if (scope) await platform.run.cleanupManagerScope({ scope, ours: isRunUnit });
      for (const row of platform.run.commandProcesses(pid, null)) platform.run.signalCommand(row, 'SIGKILL');
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

export async function runUninstall(request: UninstallRequest, say: (line: string) => void, terminal?: InstallationTerminal): Promise<UninstallResult> {
  const { env } = request, t = serverText(uiLocaleFromEnvironment(env));
  const refuse: Refuse = (line, { code = PROBLEM_CODE.conflict, reason } = {}) => {
    say(line);
    throw new Problem(code, 'Uninstall did not start. Nothing was changed.', undefined, { reason });
  };
  if (localCaller.claimsRun(env)) refuse(t('server:uninstall.refused.agent'), { code: PROBLEM_CODE.forbidden });
  if (underSudo(env)) refuse(t('server:uninstall.refused.sudo'), { code: PROBLEM_CODE.unsafePath });
  if (!request.yes && (!(terminal?.input ?? process.stdin).isTTY || !(terminal?.output ?? process.stdout).isTTY))
    refuse(t('server:uninstall.refused.notTerminal'), { code: PROBLEM_CODE.invalidInput });
  if (request.explicit !== undefined) refuse(t('server:uninstall.refused.workspaceOption'), { code: PROBLEM_CODE.invalidInput });

  const plan = inspectUninstall(request, t, refuse);
  // The command itself is npm's to remove, unless it goes with the app's Node.js.
  const sayRemaining = () => { if (!request.deleteAppLeftovers) say(t('server:uninstall.remaining')); };
  if (!plan.steps.length && !plan.leftovers.length) {
    say(plan.recorded ? t('server:uninstall.nothingLeft') : t('server:uninstall.notInstalled'));
    for (const row of uninstallKeptRows(plan.keep, t)) say(row);
    sayRemaining();
    return { uninstalled: false, reason: 'nothing_to_remove' };
  }
  // Runs are detached from serve and outlive it. Removing the installation would leave them working with nothing
  // watching them, on code deleted under them; like a release switch, uninstall waits for them unless it is told to
  // end them.
  const assertIdle = () => {
    const { agents, updates, unknown } = runningFrom(plan.releases, plan.service), working = [...agents, ...unknown];
    if (updates.length) refuse(t('server:uninstall.busy'), { reason: { kind: 'uninstall_update_running' } });
    if (working.length && !request.stopAgents)
      refuse(t('server:uninstall.running', { count: working.length, releases: displayInstallationPath(plan.releases), pids: working.join(', ') }),
        { reason: { kind: 'uninstall_agents_running' } });
  };
  assertIdle();
  const approval = await confirmUninstall({ remove: [...plan.steps, ...plan.leftovers], keep: plan.keep }, terminal, { yes: request.yes });
  if (!approval.approved) return { uninstalled: false, reason: approval.reason };

  // The same lock as deploy, update and setup: none of them may switch or publish while its folder is removed.
  const unlock = isFolder(plan.releases) ? tryHoldReleases(plan.releases) : () => {};
  if (!unlock) return refuse(t('server:uninstall.busy'), { reason: { kind: 'uninstall_update_running' } });
  try {
    assertIdle();
    if (plan.journal) assertFinishedJournalRemoval(plan.journal);
    for (const step of plan.steps) {
      const subject = displayInstallationPath(step.subject);
      try { await step.run(); }
      catch (cause) {
        say(cause instanceof ServiceLeft ? cause.line : t('server:uninstall.stoppedAt', { subject, failure: failure(cause) }));
        throw new Error('Uninstall did not complete', { cause });
      }
      say(step.kind === 'agents' ? t('server:uninstall.agentsStopped') : t('server:uninstall.removed', { subject }));
    }
    // The desktop app keeps its own folders here too; without them nothing is left to hold.
    removeIfEmpty(productFolders(env).root);
    // This command may run on the app's own Node.js, so these go once it has ended.
    if (request.deleteAppLeftovers) removeDesktopAppLeftovers(env, process.pid);
    for (const { subject } of plan.leftovers) say(t('server:uninstall.goesAfterwards', { subject: displayInstallationPath(subject) }));
  } finally { unlock(); }
  say(plan.dataStays ? t('server:uninstall.done') : t('server:uninstall.doneWithoutData'));
  for (const row of uninstallKeptRows(plan.keep, t)) say(row);
  sayRemaining();
  return { uninstalled: true };
}
