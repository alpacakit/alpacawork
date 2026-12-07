/** One screen installation job, using the same root-scoped lock as deploy and skills update. */
import { defaultUiLocale } from '@alpacawork/core/ui-language';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY_SKILL_OFFERS, SKILL_OFFERS, skillInstallRequestSchema, skillTool, type RepositorySkillOffer, type RepositorySkillUpdateResult, type SkillJob, type SkillName, type SkillTool, type SkillStatus, type SkillsResponse } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE, parseInput, redactSecrets, hasCode, executableCandidates } from '@alpacawork/core';
import { serverText, type ServerLocale } from '@alpacawork/i18n/server';
import { BUNDLED_SKILL_NAMES, REQUIRED_MANAGED_SKILL, InstalledSkillsStore } from '@alpacawork/core/installed-skills';
import { appRoot } from '../app-paths.js';
import { installationSkillsRoot } from './setup.js';
import { ManagedSkillsWriter, prepareTree } from './skills.js';
import { inspectAgentSkillLinks, syncAgentSkillLinks } from './agent-skill-links.js';
import { detectSetupAgents } from './setup-ai.js';
import { FirstRunCommandFailure, runFirstRunCommand, type FirstRunCommand } from './first-run-command.js';
import { readRepositorySkillDates, RepositorySkillVersions, repositorySkillVersions, type RepositorySkillRevision } from './repository-skill-versions.js';
import { clearRepositorySkillFailure, readRepositorySkillUpdate, saveRepositorySkillUpdate, reviewedSkillState,
  type RepositorySkillUpdateItem, type RepositorySkillUpdatePlan } from './repository-skill-update.js';
import { createRepositorySkillStage, exchangeRepositorySkill, readRepositorySkillPlacement, recordRepositorySkillPlacement,
  recoverRepositorySkill, repositorySkillIdentity } from './repository-skill-placement.js';

type FinishedSkill<Name extends SkillName = SkillName> = Extract<SkillJob['items'][number], { state: 'done' | 'failed' }> & { name: Name };
const SKILLS_PACKAGE = 'skills@1.8.1';
class ToolStepFailure extends Error {}
const sourceUrl = (repo: string) => `https://github.com/${repo}.git`;
export function skillInstallCommand(raw: unknown, sha?: string, scope: "global" | "project" = "global"): string[] {
  const { names } = parseInput(skillInstallRequestSchema, { names: [raw] });
  const offer = REPOSITORY_SKILL_OFFERS.find(offer => offer.name === names[0]);
  if (!offer) throw new Problem(PROBLEM_CODE.invalidInput, 'This skill is bundled');
  const source = sourceUrl(offer.from.repo) + (sha ? `#${sha}` : '');
  return ['--yes', SKILLS_PACKAGE, 'add', source, ...scope === 'global' ? ['--global'] : [], '--agent', 'codex', '--skill', offer.name, '--yes', '--json'];
}
export class FirstRunSkills {
  private job: SkillJob | null = null;
  private work: Promise<void> | undefined;
  private request: { opId: string; names: SkillName[] } | undefined;
  private readonly abort = new AbortController();
  readonly root: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly repositoryVersions: RepositorySkillVersions;
  constructor(private readonly input: { env?: NodeJS.ProcessEnv; release?: string; run?: FirstRunCommand;
    fetchCommit?: typeof fetch; locale?: () => ServerLocale } = {}) {
    this.env = { ...input.env ?? process.env, GIT_TERMINAL_PROMPT: '0', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' };
    this.root = installationSkillsRoot(this.env);
    this.repositoryVersions = input.fetchCommit ? new RepositorySkillVersions(input.fetchCommit) : repositorySkillVersions;
  }
  private placed(name: string) {
    try { return !!statSync(join(this.root, name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile(); }
    catch (error) { if (hasCode(error, 'ELOOP') || hasCode(error, 'ENOTDIR')) return false; throw error; }
  }
  /** A skill that drives a command is of no use without it, so both have to be there. */
  private installed(name: SkillName) {
    const tool = skillTool(name);
    return this.placed(name) && (!tool || executableCandidates(tool.command, this.env.PATH ?? '', this.env.HOME!).length > 0);
  }
  isInstalledAddon(name: string): boolean {
    return name !== REQUIRED_MANAGED_SKILL && BUNDLED_SKILL_NAMES.some(bundled => bundled === name) && this.placed(name);
  }
  private links(name: SkillName) { return inspectAgentSkillLinks(this.root, [name], detectSetupAgents(this.env.HOME!, this.env)); }
  private linkStatus(name: SkillName): SkillStatus['claudeLink'] {
    const links = this.links(name);
    return links.some(link => link.action === 'conflict') ? 'conflict' : links.length === 0 ? 'none'
      : links.every(link => link.action === 'keep') ? 'ok' : 'missing';
  }
  async status(): Promise<SkillsResponse> {
    const versions = readRepositorySkillDates(this.root);
    const skills = SKILL_OFFERS.map(({ name, from }): SkillStatus => {
      const installed = this.installed(name);
      const placement = installed && from.kind === 'repo' ? readRepositorySkillPlacement(this.root, name) : null;
      return { name, installed, installedAt: placement === undefined ? versions[name] ?? null : placement?.date ?? null,
        available: from.kind === 'bundled' ? statSync(join(this.input.release ?? appRoot(import.meta.url), 'skills', name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile() ? 'yes' : 'no' : 'unknown',
        claudeLink: this.linkStatus(name) };
    });
    const failures = readRepositorySkillUpdate(this.root)?.failures;
    return { skills, place: this.root, job: this.job ? structuredClone(this.job) : null,
      ...(failures?.length ? { repositoryUpdateFailures: failures } : {}) };
  }
  latest() { return this.repositoryVersions.latest(); }
  install(raw: unknown, opId?: string): { job: SkillJob } {
    const { names } = parseInput(skillInstallRequestSchema, raw);
    if (opId && this.request?.opId === opId && this.job) {
      if (JSON.stringify(this.request.names) !== JSON.stringify(names)) throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Operation ID belongs to another skill selection');
      return { job: structuredClone(this.job) };
    }
    if (this.job && !this.job.finished) throw new Problem(PROBLEM_CODE.busy, 'Skill installation is already running', { job: structuredClone(this.job) });
    if (this.abort.signal.aborted) throw new Problem(PROBLEM_CODE.unavailable, 'Server is closing');
    this.job = { id: randomUUID(), items: names.map(name => ({ name, state: 'waiting' })), finished: false };
    this.request = opId ? { opId, names: [...names] } : undefined;
    const response = { job: structuredClone(this.job) };
    this.work = this.perform(this.job).catch(() => {
      for (let at = 0; at < this.job!.items.length; at++) {
        const item = this.job!.items[at]!;
        if (item.state !== 'done' && item.state !== 'failed') this.job!.items[at] = { name: item.name, state: 'failed', reason: 'other', detail: 'Skill installation could not acquire or use the shared installation lock.' };
      }
      this.job!.finished = true;
    });
    return response;
  }
  private async perform(job: SkillJob) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    await new InstalledSkillsStore(this.root).session(async session => {
      for (let at = 0; at < job.items.length; at++) {
        const name = job.items[at]!.name;
        job.items[at] = { name, state: 'installing' };
        try {
          if (this.abort.signal.aborted) throw new FirstRunCommandFailure('timeout');
          if (this.linkStatus(name) === 'conflict') {
            job.items[at] = this.linkFailure(name); continue;
          }
          const repository = REPOSITORY_SKILL_OFFERS.find(offer => offer.name === name);
          if (repository) {
            const result = await this.installRepositorySkill(repository, this.abort.signal);
            if (result.state === 'done') clearRepositorySkillFailure(this.root, name);
            job.items[at] = result;
            continue;
          }
          if (!this.installed(name)) {
            const bundled = BUNDLED_SKILL_NAMES.find(each => each === name);
            if (bundled && (!session.current?.receipt.skills.some(skill => skill.name === 'alpacawork') ||
              !statSync(join(this.root, 'alpacawork/SKILL.md'), { throwIfNoEntry: false })?.isFile())) {
              const t = serverText(this.input.locale?.() ?? defaultUiLocale);
              job.items[at] = { name, state: 'failed', reason: 'other', detail: t('server:setup.skills.baseMissing') }; continue;
            }
            if (bundled) await new ManagedSkillsWriter({ root: this.root }).install({ version: 2,
              operationId: randomUUID(), release: this.input.release ?? appRoot(import.meta.url), intent: { place: [bundled], remove: [] } }, session);
          }
          job.items[at] = this.finishSkill(name);
        } catch (error) {
          job.items[at] = this.failure(name, error);
        }
      }
    }, { signal: this.abort.signal });
    job.finished = true;
  }
  /** The app switch uses the same installer and lock, limited to the revisions its review selected. */
  async updateRepositories(operationId: string, plan: RepositorySkillUpdatePlan): Promise<void> {
    if (!plan.length) return;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(60_000)]);
    await new InstalledSkillsStore(this.root).session(async () => {
      const previous = readRepositorySkillUpdate(this.root);
      if (previous?.operationId === operationId) return;
      const items: RepositorySkillUpdateResult['items'] = [];
      for (const item of plan) {
        const { name } = item;
        try {
          items.push(await this.updateRepositorySkill(item, signal));
        } catch (error) {
          items.push(this.failure(name, error));
        }
      }
      const failures = new Map(previous?.failures.map(item => [item.name, item]));
      for (const item of items) {
        if (item.state === 'failed') failures.set(item.name, item);
        else failures.delete(item.name);
      }
      saveRepositorySkillUpdate(this.root, { operationId, items, failures: [...failures.values()] });
    });
  }

  private async updateRepositorySkill(item: RepositorySkillUpdateItem, signal: AbortSignal): Promise<FinishedSkill<RepositorySkillOffer['name']>> {
    const { name, revision } = item;
    const changed = () => ({ name, state: 'failed' as const, reason: 'other' as const, detail: 'The installed skill changed after review.' });
    const recovered = recoverRepositorySkill(this.root, name);
    if (recovered === 'changed') return changed();
    const before = reviewedSkillState(this.root, item, this.env);
    if (before === 'current') return { name, state: 'done' };
    if (before === 'changed') return changed();
    if (!revision) return { name, state: 'failed', reason: 'unreachable' };
    if (this.linkStatus(name) === 'conflict') return this.linkFailure(name);
    const stage = createRepositorySkillStage(this.root);
    let exchangeOwnsStage = false;
    try {
      await this.downloadRepositorySkill(name, signal, revision, stage.directory);
      const staged = join(stage.root, name);
      const placed = statSync(join(staged, 'SKILL.md'), { throwIfNoEntry: false });
      if (!placed?.isFile()) throw new Error('The installer did not stage the selected skill.');
      prepareTree(staged);
      const identity = repositorySkillIdentity(stage.root, name);
      if (!identity) throw new Error('The staged skill could not be identified.');
      const links = this.finishSkill(name);
      if (links.state === 'failed') return links;
      const after = reviewedSkillState(this.root, item, this.env);
      if (after === 'current') return { name, state: 'done' };
      if (after === 'changed') return changed();

      exchangeOwnsStage = true;
      const result = exchangeRepositorySkill(this.root, name, { identity: item.directory, date: item.installedAt },
        { identity, date: revision.date }, stage.id);
      return result === 'done' ? { name, state: 'done' } : changed();
    } finally {
      if (!exchangeOwnsStage) rmSync(stage.directory, { recursive: true, force: true });
    }
  }

  private async installRepositorySkill(offer: RepositorySkillOffer, signal: AbortSignal): Promise<FinishedSkill<RepositorySkillOffer['name']>> {
    const { name } = offer, tool = skillTool(name);
    if (signal.aborted) throw new FirstRunCommandFailure('timeout');
    // A failed installer may have changed files; discard the old version before placement.
    recoverRepositorySkill(this.root, name);
    recordRepositorySkillPlacement(this.root, name, null);
    if (tool) await this.prepareTool(tool, signal);
    const revision = await this.repositoryVersions.refresh(offer);
    await this.downloadRepositorySkill(name, signal, revision);
    return this.recordRepositoryInstall(name, revision);
  }

  private async downloadRepositorySkill(name: RepositorySkillOffer['name'], signal: AbortSignal, revision: RepositorySkillRevision | null, cwd?: string) {
    if (signal.aborted) throw new FirstRunCommandFailure('timeout');
    await (this.input.run ?? runFirstRunCommand)('npx', skillInstallCommand(name, revision?.sha, cwd ? 'project' : 'global'),
      { env: this.env, signal, timeout: 90_000, cwd });
  }

  private recordRepositoryInstall(name: RepositorySkillOffer['name'], revision: RepositorySkillRevision | null) {
    const result = this.finishSkill(name);
    if (result.state === 'done') {
      const identity = repositorySkillIdentity(this.root, name);
      recordRepositorySkillPlacement(this.root, name, identity ? { identity, date: revision?.date ?? null } : null);
    }
    return result;
  }

  private finishSkill<Name extends SkillName>(name: Name): FinishedSkill<Name> {
    if (!this.placed(name)) throw new Error('The installer did not place the selected skill files. Try again or deselect this skill.');
    syncAgentSkillLinks(this.root, { place: [name], remove: [] }, detectSetupAgents(this.env.HOME!, this.env));
    return this.linkStatus(name) === 'conflict' || this.linkStatus(name) === 'missing'
      ? { name, state: 'failed', reason: 'link_conflict', detail: 'The Claude Code skill link could not be created.' }
      : { name, state: 'done' };
  }

  private linkFailure<Name extends SkillName>(name: Name): FinishedSkill<Name> {
    return { name, state: 'failed', reason: 'link_conflict', detail: 'The Claude Code skill path contains other content. It was preserved.' };
  }

  private failure<Name extends SkillName>(name: Name, error: unknown): FinishedSkill<Name> {
    if (error instanceof ToolStepFailure) return { name, state: 'failed', reason: 'other', detail: error.message };
    const detail = error instanceof FirstRunCommandFailure ? error.kind === 'missing' ? 'npx is not installed or is not on the server PATH.'
      : error.kind === 'timeout' ? 'The installer exceeded its deadline or the server stopped.' : 'The installer exited unsuccessfully. Check npm and authenticated access to the skill source.'
      : redactSecrets(error instanceof Error ? `${error.message}${error.cause instanceof Error ? ': ' + error.cause.message : ''}` : String(error));
    return { name, state: 'failed', reason: error instanceof FirstRunCommandFailure
      ? error.kind === 'timeout' ? 'timeout' : 'npm' : 'other', detail: detail.slice(0, 4000) };
  }

  /**
   * The command first, installed or brought up to date by its own package, so the skill is never placed without what
   * it drives. A failure names the step, since the screen's words for npm and GitHub do not fit it.
   */
  private async prepareTool(tool: SkillTool, signal: AbortSignal) {
    const step = `npm install --global ${tool.npm}`;
    try { await (this.input.run ?? runFirstRunCommand)('npm', ['install', '--global', tool.npm], { env: this.env, signal, timeout: 300_000 }); }
    catch (error) {
      if (!(error instanceof FirstRunCommandFailure)) throw error;
      throw new ToolStepFailure(error.kind === 'missing' ? `${step}: npm is not installed or is not on the server PATH.`
        : error.kind === 'timeout' ? `${step}: exceeded its deadline or the server stopped.` : `${step}: exited unsuccessfully.`);
    }
    if (executableCandidates(tool.command, this.env.PATH ?? '', this.env.HOME!).length === 0)
      throw new ToolStepFailure(`${step}: the ${tool.command} command is not on the server PATH afterwards. Check where npm installs global commands.`);
  }
  async close() { this.abort.abort(); await this.work; }
}
