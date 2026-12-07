/** The durable receipt owns the active version and an interrupted exchange's recovery. */
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { skillVersionDateSchema, type SkillName } from '@alpacawork/contract';
import { digestBytes, exchangePaths, hasCode } from '@alpacawork/core';
import { managedSkillsRoot, skillsReceiptDirectory } from '@alpacawork/core/installed-skills';
import { publishRecord, readRecord, syncDirectory } from './skill-files.js';

/** Include every installed file so replacing a helper cannot leave the review valid. Never follow links. */
export function repositorySkillIdentity(root: string, name: SkillName) {
  try {
    const directory = join(root, name);
    if (!lstatSync(directory).isDirectory() || !lstatSync(join(directory, 'SKILL.md')).isFile()) return null;
    const entries: [string, string][] = [];
    const visit = (relative: string): boolean => {
      const path = join(directory, relative), stat = lstatSync(path, { bigint: true });
      if (!stat.isDirectory() && !stat.isFile()) return false;
      // Exchanging a directory changes its own ctime. Its inode and contents must still match after the exchange.
      entries.push([relative, [stat.dev, stat.ino, stat.mode, relative ? stat.ctimeNs : stat.mtimeNs].join(':')]);
      return !stat.isDirectory() || readdirSync(path).sort().every(child => visit(join(relative, child)));
    };
    return visit('') ? digestBytes(JSON.stringify(entries)) : null;
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return null;
    throw error;
  }
}

const placementSchema = z.object({ identity: z.string(), date: skillVersionDateSchema }).strict();
export type Placement = z.infer<typeof placementSchema>;
const exchangeSchema = z.object({ stageId: z.uuid(), next: placementSchema }).strict();
const receiptSchema = z.object({ placed: placementSchema.nullable(), pending: exchangeSchema.optional() }).strict();
type Receipt = z.infer<typeof receiptSchema>;
const receiptPath = (root: string, name: SkillName) => join(skillsReceiptDirectory(root), 'repository-skills', name + '.json');
const readReceipt = (root: string, name: SkillName) => {
  const saved = readRecord(receiptPath(root, name));
  return saved === null ? undefined : receiptSchema.parse(saved);
};
const saveReceipt = (root: string, name: SkillName, receipt: Receipt) =>
  publishRecord(receiptPath(root, name), receiptSchema.parse(receipt));
const stagePath = (root: string, id: string) => join(dirname(root), '.alpacawork-repository-skill-' + id);

export function createRepositorySkillStage(root: string) {
  const id = randomUUID(), directory = stagePath(root, id);
  mkdirSync(directory, { mode: 0o700 });
  return { id, directory, root: managedSkillsRoot(directory) };
}

/** The tree at the live name proves the version, including between exchange and commit. */
export function readRepositorySkillPlacement(root: string, name: SkillName): Placement | null | undefined {
  const saved = readReceipt(root, name);
  if (saved === undefined) return undefined;
  const identity = repositorySkillIdentity(root, name);
  return [saved.placed, saved.pending?.next].find(placement => placement?.identity === identity) ?? null;
}

export function recordRepositorySkillPlacement(root: string, name: SkillName, placed: Placement | null): void {
  saveReceipt(root, name, { placed });
}

/** Staging and both identities are saved before any live directory move. Called with the skill-root lock. */
export function exchangeRepositorySkill(root: string, name: SkillName, previous: Placement, next: Placement, stageId: string) {
  const pending = { stageId, next };
  saveReceipt(root, name, { placed: previous, pending });
  const stageRoot = managedSkillsRoot(stagePath(root, stageId));
  try {
    exchangePaths(join(stageRoot, name), join(root, name));
  } catch (error) {
    // A refused native exchange leaves the live name as it was. Reconcile the saved evidence before returning.
    recoverRepositorySkill(root, name);
    throw error;
  }
  return recoverRepositorySkill(root, name);
}

/** Recover from the observed pair, including an interruption immediately before or after either exchange. */
export function recoverRepositorySkill(root: string, name: SkillName): 'ready' | 'done' | 'changed' {
  const saved = readReceipt(root, name), pending = saved?.pending;
  if (!pending || !saved.placed) return 'ready';
  const { placed } = saved;
  const stage = stagePath(root, pending.stageId), stageRoot = managedSkillsRoot(stage);
  const live = join(root, name), staged = join(stageRoot, name);
  const liveIdentity = repositorySkillIdentity(root, name), stagedIdentity = repositorySkillIdentity(stageRoot, name);
  const preserve = (cause?: unknown) => new Error(
    `A skill tree was preserved at ${staged}. Review the preserved and live folders before trying again.`, { cause });
  const sync = () => { syncDirectory(root); syncDirectory(stageRoot); };
  const finish = (placement: Placement, discarded?: Placement) => {
    recordRepositorySkillPlacement(root, name, placement);
    if (discarded && repositorySkillIdentity(stageRoot, name) === discarded.identity)
      rmSync(staged, { recursive: true, force: true });
    // A user may have stored the displaced tree under another name after a failed restoration.
    for (const directory of [stageRoot, dirname(stageRoot), stage]) {
      try { rmdirSync(directory); }
      catch (error) {
        if (hasCode(error, 'ENOTEMPTY')) break;
        if (!hasCode(error, 'ENOENT')) throw error;
      }
    }
  };

  // The exchange was not made or was already rolled back. A staged download can be removed in either case.
  if (stagedIdentity === pending.next.identity) {
    finish(placed, pending.next);
    return liveIdentity === placed.identity ? 'ready' : 'changed';
  }
  // The displaced folder is gone. Retain the live tree without crediting the interrupted update.
  // An explicit installation can now proceed after the user moved the displaced folder to safety.
  if (stagedIdentity === null && !lstatSync(staged, { throwIfNoEntry: false })) {
    finish(placed);
    return 'changed';
  }
  if (liveIdentity !== pending.next.identity) throw preserve();

  let syncFault: unknown;
  if (stagedIdentity === placed.identity) {
    try { sync(); } catch (cause) { syncFault = cause; }
    if (!syncFault) {
      finish(pending.next, placed);
      return 'done';
    }
  }
  // The displaced tree is different from the authorized one, or synchronizing the exchange failed.
  try {
    if (!lstatSync(staged, { throwIfNoEntry: false }) || repositorySkillIdentity(root, name) !== pending.next.identity)
      throw new Error('The folders changed before restoration.');
    exchangePaths(staged, live);
    if (repositorySkillIdentity(stageRoot, name) !== pending.next.identity)
      throw new Error('The live skill changed during restoration.');
    sync();
  } catch (cause) {
    throw preserve(cause);
  }
  finish(placed, pending.next);
  if (syncFault) throw syncFault;
  return 'changed';
}
