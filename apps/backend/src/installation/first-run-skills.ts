/** One screen installation job, using the same root-scoped lock as deploy and skills update. */
import { defaultUiLocale } from '@alpacawork/core/ui-language';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { REPOSITORY_SKILL_OFFERS, SKILL_OFFERS, skillInstallRequestSchema, skillNameSchema, skillTool, type RepositorySkillOffer, type SkillInstallRequest, type SkillJob, type SkillName, type SkillTool, type SkillStatus, type SkillsResponse } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE, parseInput, redactSecrets, hasCode, executableCandidates } from '@alpacawork/core';
import { serverText, type ServerLocale } from '@alpacawork/i18n/server';
import { BUNDLED_SKILL_NAMES, REQUIRED_MANAGED_SKILL, InstalledSkillsStore, SkillsRefused } from '@alpacawork/core/installed-skills';
import { appRoot } from '../app-paths.js';
import { installationSkillsRoot } from './setup.js';
import { ManagedSkillsWriter } from './skills.js';
import { inspectAgentSkillLinks, syncAgentSkillLinks } from './agent-skill-links.js';
import { detectSetupAgents } from './setup-ai.js';
import { FirstRunCommandFailure, runFirstRunCommand, type FirstRunCommand } from './first-run-command.js';
import { InstalledRepositorySkillVersions, RepositorySkillVersions } from './repository-skill-versions.js';

const SKILLS_PACKAGE = 'skills@1.8.1';
class ToolStepFailure extends Error {}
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
  private work: Promise<void> | undefined;
  private request: { opId: string; asked: SkillInstallRequest } | undefined;
  private readonly abort = new AbortController();
  readonly root: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly repositoryVersions: RepositorySkillVersions;
  private readonly installedVersions: InstalledRepositorySkillVersions;
  constructor(private readonly input: { env?: NodeJS.ProcessEnv; release?: string; run?: FirstRunCommand;
    fetchCommit?: typeof fetch; locale?: () => ServerLocale } = {}) {
    this.env = { ...input.env ?? process.env, GIT_TERMINAL_PROMPT: '0', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' };
    this.root = installationSkillsRoot(this.env);
    this.repositoryVersions = new RepositorySkillVersions(input.fetchCommit);
    this.installedVersions = new InstalledRepositorySkillVersions(this.root);
  }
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
  private links(name: SkillName) { return inspectAgentSkillLinks(this.root, [name], detectSetupAgents(platform.user.home(this.env), this.env)); }
  private linkStatus(name: SkillName): SkillStatus['claudeLink'] {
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
  async status(): Promise<SkillsResponse> {
    const versions = this.installedVersions.read(), recorded = this.recorded();
    const skills = SKILL_OFFERS.map(({ name, from }): SkillStatus => {
      const installed = this.installed(name);
      return { name, installed, installedAt: installed && from.kind === 'repo' ? versions[name] ?? null : null,
        available: from.kind === 'bundled' ? statSync(join(this.input.release ?? appRoot(import.meta.url), 'skills', name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile() ? 'yes' : 'no' : 'unknown',
        claudeLink: this.linkStatus(name), updatesWithApp: from.kind === 'bundled' && recorded.has(name) };
    });
    return { skills, place: this.root, job: this.job ? structuredClone(this.job) : null };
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
    this.job = { id: randomUUID(), press, items: names.map(name => ({ name, state: 'waiting' })), finished: false };
    this.request = opId ? { opId, asked } : undefined;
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
        const name = job.items[at]!.name, tool = skillTool(name);
        job.items[at] = { name, state: 'installing' };
        // A fetched skill's date is recorded only once it is usable, its links included, so a failure is offered again.
        let installedAt: [RepositorySkillOffer['name'], string | null] | undefined;
        try {
          if (this.abort.signal.aborted) throw new FirstRunCommandFailure('timeout');
          if (this.linkStatus(name) === 'conflict') {
            job.items[at] = { name, state: 'failed', reason: 'link_conflict', detail: 'The Claude Code skill path contains other content. It was preserved.' }; continue;
          }
          const placed = this.placed(name), replaces = job.press === 'update' || job.press === 'takeOver';
          if (!placed && !replaces && this.occupied(name)) {
            job.items[at] = { name, state: 'failed', reason: 'folder_in_use', detail: 'The skill folder holds other files and no SKILL.md. They were preserved.' }; continue;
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
            try { await (this.input.run ?? runFirstRunCommand)('npx', skillInstallCommand(name, revision?.sha), { env: this.env, signal: this.abort.signal, timeout: 90_000 }); }
            catch (error) {
              // What a failed first install left would pass for a person's own files and be kept by the next one.
              if (!placed && this.placed(name)) rmSync(join(this.root, name), { recursive: true, force: true });
              throw error;
            }
            installedAt = [repository.name, revision?.date ?? null];
          } else if (job.press === 'takeOver' || !this.installed(name)) {
            // An offer this release carries is copied from it, after the alpacawork skill it adds to.
            const bundled = BUNDLED_SKILL_NAMES.find(each => each === name);
            if (bundled && (!session.current?.receipt.skills.some(skill => skill.name === 'alpacawork') ||
              !statSync(join(this.root, 'alpacawork/SKILL.md'), { throwIfNoEntry: false })?.isFile())) {
              const t = serverText(this.input.locale?.() ?? defaultUiLocale);
              job.items[at] = { name, state: 'failed', reason: 'other', detail: t('server:setup.skills.baseMissing') }; continue;
            }
            if (bundled) await new ManagedSkillsWriter({ root: this.root }).install({ version: 2,
              operationId: randomUUID(), release: this.input.release ?? appRoot(import.meta.url), intent: { place: [bundled], remove: [] } }, session);
          }
          if (!this.placed(name)) throw new Error('The installer did not place the selected skill files. Try again or deselect this skill.');
          syncAgentSkillLinks(this.root, { place: [name], remove: [] }, detectSetupAgents(platform.user.home(this.env), this.env));
          if (this.linkStatus(name) === 'conflict' || this.linkStatus(name) === 'missing')
            job.items[at] = { name, state: 'failed', reason: 'link_conflict', detail: 'The Claude Code skill link could not be created.' };
          else {
            if (installedAt) this.installedVersions.record(...installedAt);
            job.items[at] = { name, state: 'done' };
          }
        } catch (error) {
          if (error instanceof ToolStepFailure) { job.items[at] = { name, state: 'failed', reason: 'other', detail: error.message }; continue; }
          const detail = error instanceof FirstRunCommandFailure ? error.kind === 'missing' ? 'npx is not installed or is not on the server PATH.'
            : error.kind === 'timeout' ? 'The installer exceeded its deadline or the server stopped.' : 'The installer exited unsuccessfully. Check npm and authenticated access to the skill source.'
            : redactSecrets(error instanceof Error ? `${error.message}${error.cause instanceof Error ? ': ' + error.cause.message : ''}` : String(error));
          job.items[at] = { name, state: 'failed', reason: error instanceof FirstRunCommandFailure
            ? error.kind === 'timeout' ? 'timeout' : 'npm' : 'other', detail: detail.slice(0, 4000) };
        }
      }
    }, { signal: this.abort.signal });
    job.finished = true;
  }
  /**
   * The command first, installed or brought up to date by its own package, so the skill is never placed without what
   * it drives. A failure names the step, since the screen's words for npm and GitHub do not fit it.
   */
  private async prepareTool(tool: SkillTool) {
    const step = `npm install --global ${tool.npm}`;
    try { await (this.input.run ?? runFirstRunCommand)('npm', ['install', '--global', tool.npm], { env: this.env, signal: this.abort.signal, timeout: 300_000 }); }
    catch (error) {
      if (!(error instanceof FirstRunCommandFailure)) throw error;
      throw new ToolStepFailure(error.kind === 'missing' ? `${step}: npm is not installed or is not on the server PATH.`
        : error.kind === 'timeout' ? `${step}: exceeded its deadline or the server stopped.` : `${step}: exited unsuccessfully.`);
    }
    if (executableCandidates(tool.command, platform.commands.path(this.env), platform.user.home(this.env)).length === 0)
      throw new ToolStepFailure(`${step}: the ${tool.command} command is not on the server PATH afterwards. Check where npm installs global commands.`);
  }
  async close() { this.abort.abort(); await this.work; }
}
