import { z } from 'zod';

/**
 * The skills setup offers, most recommended first. `ticked` ones are selected at first; `recommended` ones carry the
 * mark in setup; a beta one is marked as such. A skill made by someone other than alpacawork's makers names them in
 * `from.maker` (the company), shown beside its title wherever it is offered. Names, origins and how a skill is installed (fetched from its repo, or
 * copied from this release) are authoritative here; what each is for belongs to i18n. A skill that drives a command
 * names it in `tool`: the npm package that provides the command is installed before the skill is placed, and the skill
 * counts as installed only while the command is on the server's PATH. agent-browser uses a Chrome already on the PC and
 * is not told to download its own: a downloaded one comes first and cannot start under Ubuntu's sandbox restriction. Such a skill gives
 * agents the browser or the desktop, so it is neither ticked nor marked: the person chooses it; `guide` is the docs page
 * (docs/<language>/<guide>) on where it comes from, what it needs and how to remove it.
 */
export const SKILL_OFFERS = [
  { name: 'alpacawork-betterreport', from: { kind: 'bundled' }, ticked: true, recommended: true, beta: false },
  { name: 'alpacawork-betterdecision', from: { kind: 'bundled' }, ticked: true, recommended: true, beta: false },
  { name: 'agent-browser', from: { kind: 'repo', repo: 'vercel-labs/agent-browser', maker: 'Vercel' }, ticked: false, recommended: false, beta: false,
    tool: { command: 'agent-browser', npm: 'agent-browser', guide: 'browser-and-desktop.md' } },
  { name: 'agent-desktop', from: { kind: 'repo', repo: 'vercel-labs/agent-desktop', maker: 'Vercel' }, ticked: false, recommended: false, beta: false,
    tool: { command: 'agent-desktop', npm: 'agent-desktop', guide: 'browser-and-desktop.md' } },
  { name: 'alpacawork-betterquality', from: { kind: 'bundled' }, ticked: false, recommended: false, beta: true },
  { name: 'alpacawork-modelpickoptimizer', from: { kind: 'bundled' }, ticked: false, recommended: false, beta: true },
] as const;
type SkillOffer = typeof SKILL_OFFERS[number];
export type SkillTool = Extract<SkillOffer, { tool: unknown }>['tool'];
/** The tool a skill drives, if any. */
export const skillTool = (name: SkillName): SkillTool | undefined => {
  const offer: SkillOffer | undefined = SKILL_OFFERS.find(offer => offer.name === name);
  return offer && 'tool' in offer ? offer.tool : undefined;
};
export type SkillName = SkillOffer['name'];
export type RepositorySkillOffer = Extract<SkillOffer, { from: { kind: 'repo' } }>;
export const REPOSITORY_SKILL_OFFERS = SKILL_OFFERS.filter((offer): offer is RepositorySkillOffer => offer.from.kind === 'repo');
export const repositorySkillNameSchema = z.enum(REPOSITORY_SKILL_OFFERS.map(offer => offer.name));
export const skillNameSchema = z.enum(SKILL_OFFERS.map(skill => skill.name));
export const skillVersionDateSchema = z.iso.datetime({ offset: true }).nullable();
/**
 * What a person pressed: put it on this PC, link it to Claude Code, bring one fetched from GitHub up to date, replace
 * bundled files placed by hand and record them, so updates of alpacawork reach them from then on, or take it off this PC.
 * The first two add what is missing beside the files already there; the others replace or delete those. The job keeps it, since what a job leaves half done does not tell what was asked.
 */
export const skillPressSchema = z.enum(['install', 'connect', 'update', 'takeOver', 'remove']);
export type SkillPress = z.infer<typeof skillPressSchema>;
export const skillFailureReasonSchema = z.enum(['unreachable', 'link_conflict', 'folder_in_use', 'npm', 'timeout', 'other']);
export const skillStatusSchema = z.object({
  name: skillNameSchema, installed: z.boolean(), available: z.enum(['yes', 'no', 'unknown']),
  claudeLink: z.enum(['ok', 'missing', 'conflict', 'none']),
  /** Committer date of the repository version installed on this machine. */
  installedAt: skillVersionDateSchema,
  /** The installation record lists it, so an update of alpacawork replaces its files. False for one placed by hand or fetched from GitHub. */
  updatesWithApp: z.boolean(),
  /** Its files are the ones the running alpacawork carries. False for one fetched from GitHub. */
  asBundled: z.boolean(),
  /** How the last press on it went wrong, until one on it ends well: a press on another skill does not settle it. */
  failed: z.object({ press: skillPressSchema, reason: skillFailureReasonSchema, detail: z.string().max(4000).optional() }).strict().nullable(),
}).strict();
export type SkillStatus = z.infer<typeof skillStatusSchema>;
export const skillJobItemSchema = z.discriminatedUnion('state', [
  z.object({ name: skillNameSchema, state: z.enum(['waiting', 'installing', 'done']) }).strict(),
  z.object({ name: skillNameSchema, state: z.literal('failed'), reason: skillFailureReasonSchema, detail: z.string().max(4000).optional() }).strict(),
]);
const uniqueNames = <T extends { name: SkillName }>(items: T[]) => new Set(items.map(item => item.name)).size === items.length;
export const skillJobSchema = z.object({
  id: z.string().min(1), press: skillPressSchema, items: z.array(skillJobItemSchema).min(1).max(SKILL_OFFERS.length).refine(uniqueNames), finished: z.boolean(),
}).strict().refine(job => job.finished === job.items.every(item => item.state === 'done' || item.state === 'failed'));
export type SkillJob = z.infer<typeof skillJobSchema>;
export const skillsResponseSchema = z.object({
  skills: z.array(skillStatusSchema).length(SKILL_OFFERS.length).refine(uniqueNames), place: z.string().min(1), job: skillJobSchema.nullable(),
}).strict();
export type SkillsResponse = z.infer<typeof skillsResponseSchema>;
export const skillsLatestResponseSchema = z.object({
  skills: z.array(z.object({ name: repositorySkillNameSchema, latestAt: skillVersionDateSchema }).strict())
    .length(REPOSITORY_SKILL_OFFERS.length).refine(uniqueNames),
}).strict();
export type SkillsLatestResponse = z.infer<typeof skillsLatestResponseSchema>;
const bundledNames: ReadonlySet<SkillName> = new Set(SKILL_OFFERS.filter(offer => offer.from.kind === 'bundled').map(offer => offer.name));
export const skillInstallRequestSchema = z.object({
  press: skillPressSchema,
  names: z.array(skillNameSchema).min(1).max(SKILL_OFFERS.length).refine(names => new Set(names).size === names.length),
}).strict().refine(request => request.press !== 'takeOver' || request.names.every(name => bundledNames.has(name)), 'Only bundled skills can be taken over');
export type SkillInstallRequest = z.infer<typeof skillInstallRequestSchema>;
export const skillInstallResponseSchema = z.object({ job: skillJobSchema }).strict();
/**
 * Whether installing it (again) can work: nothing else stands in its place, and its files are there to copy. Remote
 * offers are selectable without probing their origin; only an explicit install may fetch them.
 */
export const canSelectSkill = (status: SkillStatus): boolean => status.claudeLink !== 'conflict' && (status.installed ||
  SKILL_OFFERS.some(offer => offer.name === status.name && (offer.from.kind === 'repo' || status.available === 'yes')));
