/** One screen installation job, using the same root-scoped lock as deploy and skills update. */
import { defaultUiLocale } from '@alpacawork/core/ui-language';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { REPOSITORY_SKILL_OFFERS, SKILL_OFFERS, skillInstallRequestSchema, skillNameSchema, skillTool, type RepositorySkillOffer, type SkillInstallRequest, type SkillJob, type SkillName, type SkillTool, type SkillStatus, type SkillsResponse } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE, parseInput, redactSecrets, hasCode, executableCandidates } from '@alpacawork/core';
import { serverText, type ServerLocale } from '@alpacawork/i18n/server';
import { BUNDLED_SKILL_NAMES, REQUIRED_MANAGED_SKILL, bundledSkillSelection, InstalledSkillsStore, SkillsRefused, type ManagedSkillName, type SkillInstallSession } from '@alpacawork/core/installed-skills';
import { appRoot } from '../app-paths.js';
import { installationSkillsRoot } from './setup.js';
import { ManagedSkillsWriter } from './skills.js';
import { sameTree } from './skill-files.js';
import { inspectAgentSkillLinks, syncAgentSkillLinks } from './agent-skill-links.js';
import { detectSetupAgents } from './setup-ai.js';
import { FirstRunCommandFailure, runFirstRunCommand, type FirstRunCommand } from './first-run-command.js';
import { InstalledRepositorySkillVersions, RepositorySkillVersions } from './repository-skill-versions.js';

const SKILLS_PACKAGE = 'skills@1.8.1';
/** Its message is the row's own words, in the screen's language. */
class WordedFailure extends Error {}
const sourceUrl = (repo: string) => `https://github.com/${repo}.git`;
export function skillInstallCommand(raw: unknown, sha?: string): string[] {
  const name = parseInput(skillNameSchema, raw);
  const offer = REPOSITORY_SKILL_OFFERS.find(offer => offer.name === name);
  if (!offer) throw new Problem(PROBLEM_CODE.invalidInput, 'This skill is bundled');
  const source = sourceUrl(offer.from.repo) + (sha ? `#${sha}` : '');
  return ['--yes', SKILLS_PACKAGE, 'add', source, '--global', '--agent', 'codex', '--skill', offer.name, '--yes', '--json'];
}
export class FirstRunSkills {
  private job: SkillJob | null = null;
  /** What the jobs before this one left failed. */
  private readonly failures = new Map<SkillName, NonNullable<SkillStatus['failed']>>();
  private work: Promise<void> | undefined;
  private request: { opId: string; asked: SkillInstallRequest } | undefined;
  /** The placed skill whose files the job is replacing: its folder is empty for a moment, yet it is still installed. */
  private replacing: SkillName | null = null;
  private adoption: Promise<void> | undefined;
  private readonly abort = new AbortController();
  readonly root: string;
  private readonly repositoryVersions: RepositorySkillVersions;
  private readonly installedVersions: InstalledRepositorySkillVersions;
  constructor(private readonly input: { env?: NodeJS.ProcessEnv; release?: string; run?: FirstRunCommand;
    fetchCommit?: typeof fetch; locale?: () => ServerLocale;
    /** Told the folder a press is about to write, so the change history names the person; what it returns ends that. */
    writing?: (path: string) => (() => void) | undefined } = {}) {
    this.root = installationSkillsRoot(this.env);
    this.repositoryVersions = new RepositorySkillVersions(input.fetchCommit);
    this.installedVersions = new InstalledRepositorySkillVersions(this.root);
  }
  /** Read at each use: the server's PATH grows while it runs (current-path.ts). */
  private get env(): NodeJS.ProcessEnv {
    return { ...this.input.env ?? process.env, GIT_TERMINAL_PROMPT: '0', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' };
  }
  private words() { return serverText(this.input.locale?.() ?? defaultUiLocale); }
  private placed(name: string) {
    try { return !!statSync(join(this.root, name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile(); }
    catch (error) { if (hasCode(error, 'ELOOP') || hasCode(error, 'ENOTDIR')) return false; throw error; }
  }
  /** Whether its folder holds anything. An installer empties the folder first, whether or not a skill is in it. */
  private occupied(name: string) {
    const stat = statSync(join(this.root, name), { throwIfNoEntry: false });
    return !!stat && (!stat.isDirectory() || readdirSync(join(this.root, name)).length > 0);
  }
  /** A skill that drives a command is of no use without it, so both have to be there. */
  private installed(name: SkillName) {
    const tool = skillTool(name);
    return this.placed(name) && (!tool || executableCandidates(tool.command, platform.commands.path(this.env), platform.user.home(this.env)).length > 0);
  }
  isInstalledAddon(name: string): boolean {
    return name !== REQUIRED_MANAGED_SKILL && BUNDLED_SKILL_NAMES.some(bundled => bundled === name) && this.placed(name);
  }
  private links(name: SkillName | ManagedSkillName) { return inspectAgentSkillLinks(this.root, [name], detectSetupAgents(platform.user.home(this.env), this.env)); }
  private linkStatus(name: SkillName | ManagedSkillName): SkillStatus['claudeLink'] {
    const links = this.links(name);
    return links.some(link => link.action === 'conflict') ? 'conflict' : links.length === 0 ? 'none'
      : links.every(link => link.action === 'keep') ? 'ok' : 'missing';
  }
  /**
   * The skills an update of alpacawork replaces: those its installation record lists. A damaged record lists none, as
   * an update refuses to run on it too, and the skills stay readable.
   */
  private recorded(): ReadonlySet<string> {
    if (!statSync(this.root, { throwIfNoEntry: false })) return new Set();
    try { return new Set(new InstalledSkillsStore(this.root).read()?.receipt.skills.map(skill => skill.name)); }
    catch (error) { if (error instanceof SkillsRefused) return new Set(); throw error; }
  }
  private readonly release = () => this.input.release ?? appRoot(import.meta.url);
  /**
   * A bundled skill placed by hand joins alpacawork's updates by itself when its files are the ones this release carries:
   * only the record is written. One that differs may hold the person's edits, so it waits for their press, as do one
   * linked from elsewhere (a working copy) and one whose link is not in place.
   */
  private adoptable(): ManagedSkillName[] {
    if (this.job && !this.job.finished || this.abort.signal.aborted) return [];
    const recorded = this.recorded();
    if (!recorded.has(REQUIRED_MANAGED_SKILL) || !this.placed(REQUIRED_MANAGED_SKILL)) return [];
    return bundledSkillSelection(BUNDLED_SKILL_NAMES.filter(name => !recorded.has(name) && this.placed(name)
      && !lstatSync(join(this.root, name)).isSymbolicLink() && ['ok', 'none'].includes(this.linkStatus(name))
      && this.carried(name)));
  }
  /** A folder that cannot be read through is not known to be the release's, and does not hold the other skills up. */
  private carried(name: SkillName | ManagedSkillName) {
    try { return sameTree(join(this.release(), 'skills', name), join(this.root, name)); }
    catch (error) { if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM') || hasCode(error, 'ENOENT')) return false; throw error; }
  }
  /** Run as the server starts and on each read of the list. It fails neither: a skill left out keeps its press. */
  adopt(): Promise<void> {
    return this.adoption ??= (async () => {
      if (this.adoptable().length === 0) return;
      // Whoever holds the lock is writing these same folders, so a read does not wait it out; the next one looks again.
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(1000)]);
      await new InstalledSkillsStore(this.root).session(async session => {
        const place = this.adoptable();
        if (place.length > 0 && session.current?.receipt.state === 'complete')
          session.record({ operationId: randomUUID(), place, release: this.release() });
      }, { signal }).catch(error => { if (!signal.aborted) throw error; });
    })().catch(error => console.error('Skills placed by hand could not be recorded', error)).finally(() => { this.adoption = undefined; });
  }
  async status(): Promise<SkillsResponse> {
    await this.adopt();
    const versions = this.installedVersions.read(), recorded = this.recorded();
    const skills = SKILL_OFFERS.map(({ name, from }): SkillStatus => {
      const installed = this.installed(name) || this.replacing === name;
      return { name, installed, installedAt: installed && from.kind === 'repo' ? versions[name] ?? null : null,
        available: from.kind === 'bundled' ? statSync(join(this.release(), 'skills', name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile() ? 'yes' : 'no' : 'unknown',
        claudeLink: this.linkStatus(name), updatesWithApp: from.kind === 'bundled' && recorded.has(name),
        asBundled: from.kind === 'bundled' && installed && this.carried(name), failed: this.failure(name) };
    });
    return { skills, place: this.root, job: this.job ? structuredClone(this.job) : null };
  }
  /** The job has the newest word on a skill it is through with; for any other, the one before it stands. */
  private failure(name: SkillName): SkillStatus['failed'] {
    const item = this.job?.items.find(item => item.name === name);
    if (item?.state === 'done') return null;
    if (item?.state !== 'failed') return this.failures.get(name) ?? null;
    return { press: this.job!.press, reason: item.reason, ...(item.detail ? { detail: item.detail } : {}) };
  }
  latest() { return this.repositoryVersions.latest(); }
  install(raw: unknown, opId?: string): { job: SkillJob } {
    const asked = parseInput(skillInstallRequestSchema, raw), { press, names } = asked;
    if (opId && this.request?.opId === opId && this.job) {
      if (!isDeepStrictEqual(this.request.asked, asked)) throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Operation ID belongs to another skill selection', undefined,
        { reason: { kind: 'operation_id_has_different_input' } });
      return { job: structuredClone(this.job) };
    }
    if (this.job && !this.job.finished) throw new Problem(PROBLEM_CODE.busy, 'Skill installation is already running', { job: structuredClone(this.job) },
      { reason: { kind: 'skill_installation_running' } });
    if (this.abort.signal.aborted) throw new Problem(PROBLEM_CODE.unavailable, 'Server is closing', undefined,
      { reason: { kind: 'server_closing' } });
    for (const { name } of this.job?.items ?? []) {
      const failed = this.failure(name);
      if (failed) this.failures.set(name, failed); else this.failures.delete(name);
    }
    this.job = { id: randomUUID(), press, items: names.map((name, at) => ({ name, state: at === 0 ? 'installing' : 'waiting' })), finished: false };
    this.request = opId ? { opId, asked } : undefined;
    const response = { job: structuredClone(this.job) };
    this.work = this.perform(this.job).catch(() => {
      const detail = this.words()('server:setup.skills.locked');
      for (let at = 0; at < this.job!.items.length; at++) {
        const item = this.job!.items[at]!;
        if (item.state !== 'done' && item.state !== 'failed') this.job!.items[at] = { name: item.name, state: 'failed', reason: 'other', detail };
      }
      this.job!.finished = true;
    });
    return response;
  }
  private async perform(job: SkillJob) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    await new InstalledSkillsStore(this.root).session(async session => {
      for (let at = 0; at < job.items.length; at++) {
        const name = job.items[at]!.name, tool = skillTool(name);
        job.items[at] = { name, state: 'installing' };
        // A fetched skill's date is recorded only once it is usable, its links included, so a failure is offered again.
        let installedAt: [RepositorySkillOffer['name'], string | null] | undefined;
        let written: (() => void) | undefined;
        const writing = () => { written = this.input.writing?.(join(this.root, name)); };
        try {
          if (this.abort.signal.aborted) throw new FirstRunCommandFailure('timeout');
          if (job.press === 'remove') {
            writing(); await this.remove(name, session);
            job.items[at] = { name, state: 'done' }; continue;
          }
          if (this.linkStatus(name) === 'conflict') {
            job.items[at] = { name, state: 'failed', reason: 'link_conflict' }; continue;
          }
          const placed = this.placed(name), replaces = job.press === 'update' || job.press === 'takeOver';
          if (replaces && this.installed(name)) this.replacing = name;
          if (!placed && !replaces && this.occupied(name)) {
            job.items[at] = { name, state: 'failed', reason: 'folder_in_use' }; continue;
          }
          const repository = REPOSITORY_SKILL_OFFERS.find(offer => offer.name === name);
          if (repository && placed && !replaces) {
            // Its files may carry the person's own edits, so only what is missing beside them is added.
            if (tool && !this.installed(name)) await this.prepareTool(tool);
          } else if (repository) {
            // A stopped or failed step may have replaced some files. Do not publish the old date for those files,
            // so Settings offers the update again.
            if (this.installedVersions.read()[repository.name]) this.installedVersions.record(repository.name, null);
            if (tool) await this.prepareTool(tool);
            const revision = await this.repositoryVersions.refresh(repository);
            if (this.abort.signal.aborted) throw new FirstRunCommandFailure('timeout');
            writing();
            try { await (this.input.run ?? runFirstRunCommand)('npx', skillInstallCommand(name, revision?.sha), { env: this.env, signal: this.abort.signal, timeout: 90_000 }); }
            catch (error) {
              // What a failed first install left would pass for a person's own files and be kept by the next one.
              if (!placed && !replaces) rmSync(join(this.root, name), { recursive: true, force: true });
              throw error;
            }
            installedAt = [repository.name, revision?.date ?? null];
          } else if (job.press === 'takeOver' || !this.installed(name)) {
            // An offer this release carries is copied from it, after the alpacawork skill it adds to.
            const bundled = BUNDLED_SKILL_NAMES.find(each => each === name);
            if (bundled && (!session.current?.receipt.skills.some(skill => skill.name === 'alpacawork') ||
              !statSync(join(this.root, 'alpacawork/SKILL.md'), { throwIfNoEntry: false })?.isFile())) {
              throw new WordedFailure(this.words()('server:setup.skills.baseMissing'));
            }
            if (bundled) {
              writing();
              await new ManagedSkillsWriter({ root: this.root }).install({ version: 2,
                operationId: randomUUID(), release: this.release(), intent: { place: [bundled], remove: [] } }, session);
            }
          }
          if (!this.placed(name)) throw new WordedFailure(this.words()('server:setup.skills.notPlaced'));
          syncAgentSkillLinks(this.root, { place: [name], remove: [] }, detectSetupAgents(platform.user.home(this.env), this.env));
          if (this.linkStatus(name) === 'conflict' || this.linkStatus(name) === 'missing')
            job.items[at] = { name, state: 'failed', reason: 'link_conflict' };
          else {
            if (installedAt) this.installedVersions.record(...installedAt);
            job.items[at] = { name, state: 'done' };
          }
        } catch (error) {
          if (error instanceof FirstRunCommandFailure) {
            job.items[at] = { name, state: 'failed', reason: error.kind === 'timeout' ? 'timeout' : 'npm' }; continue;
          }
          const detail = error instanceof WordedFailure ? error.message : this.words()('server:setup.skills.error',
            { message: redactSecrets(error instanceof Error ? `${error.message}${error.cause instanceof Error ? ': ' + error.cause.message : ''}` : String(error)) });
          job.items[at] = { name, state: 'failed', reason: 'other', detail: detail.slice(0, 4000) };
        } finally { this.replacing = null; written?.(); }
      }
      // With its last item, not once the lock is let go: a read in between would see every item over and the job not.
      job.finished = true;
    }, { signal: this.abort.signal });
  }
  /**
   * Its folder and our link to it go. A bundled one leaves the installation record with them, so no update puts it
   * back. The command a skill drives stays: the person may use it themselves.
   */
  private async remove(name: SkillName, session: SkillInstallSession) {
    const bundled = BUNDLED_SKILL_NAMES.find(each => each === name);
    if (bundled && session.current) {
      await new ManagedSkillsWriter({ root: this.root }).install({ version: 2,
        operationId: randomUUID(), release: this.release(), intent: { place: [], remove: [bundled] } }, session);
      return;
    }
    rmSync(join(this.root, name), { recursive: true, force: true });
    syncAgentSkillLinks(this.root, { place: [], remove: [name] }, []);
    const repository = REPOSITORY_SKILL_OFFERS.find(offer => offer.name === name);
    if (repository) this.installedVersions.record(repository.name, null);
  }
  /**
   * The command first, installed or brought up to date by its own package, so the skill is never placed without what
   * it drives. A failure names the step, since the screen's words for npm and GitHub do not fit it.
   */
  private async prepareTool(tool: SkillTool) {
    const step = `npm install --global ${tool.npm}`, t = this.words();
    try { await (this.input.run ?? runFirstRunCommand)('npm', ['install', '--global', tool.npm], { env: this.env, signal: this.abort.signal, timeout: 300_000 }); }
    catch (error) {
      if (!(error instanceof FirstRunCommandFailure)) throw error;
      throw new WordedFailure(t(error.kind === 'missing' ? 'server:setup.skills.toolNoNpm'
        : error.kind === 'timeout' ? 'server:setup.skills.toolTimeout' : 'server:setup.skills.toolFailed', { step }));
    }
    if (executableCandidates(tool.command, platform.commands.path(this.env), platform.user.home(this.env)).length === 0)
      throw new WordedFailure(t('server:setup.skills.toolMissing', { step, command: tool.command }));
  }
  async close() { this.abort.abort(); await Promise.all([this.work, this.adoption]); }
}
