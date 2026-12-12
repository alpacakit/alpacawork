/** Installation facts, serialized with a single OS lock. Workspace identity belongs to SQLite. */
import { closeSync, constants, openSync, readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PUBLIC_HOST_PATTERN } from '@alpacawork/contract/inputs';
import { userConfigDirectory } from '@alpacawork/cli-kit';
import { faultReason, hasCode, platform, Problem, PROBLEM_CODE, tryLock } from '@alpacawork/core';
import { readControlWorkspaceIdentity } from '@alpacawork/db';
import { absolutePath, assertProductDirectory } from './files.js';
const absolute = z.string().refine(value => {
  try { absolutePath(value); return true; } catch { return false; }
}, 'Expected an absolute path');
const installationSteps = [
  { from: 4, to: 5, apply({ uid, ...record }: Record<string, unknown>) {
    if (Object.hasOwn(record, 'owner')) throw new Error('Unexpected owner in installation version 4');
    return { ...record, owner: String(z.number().int().nonnegative().parse(uid)) };
  } },
] as const;
export const installationVersion = installationSteps.at(-1)!.to;

/** Only a complete path to the current schema may be advertised or applied. */
function stepsFrom(version: unknown) {
  const path = [];
  for (const step of installationSteps) {
    if (step.from !== version) continue;
    path.push(step);
    version = step.to;
  }
  return version === installationVersion ? path : null;
}
export function installationCapabilities() {
  const migrate = installationSteps.filter(step => stepsFrom(step.from))
    .map(({ from }) => ({ from, to: installationVersion }));
  return { read: [...migrate.map(step => step.from), installationVersion], write: installationVersion, migrate };
}

const serviceSettingsSchema = z.object({ name: z.string().min(1), port: z.number().int().min(1).max(65535),
  publicHost: z.string().regex(PUBLIC_HOST_PATTERN).nullable(), environmentPath: z.string(), mcp: z.literal(true).optional() }).strict();
const installationSchema = z.object({
  version: z.literal(installationVersion), home: absolute,
  owner: z.string().min(1), nodeExecutable: absolute, releases: absolute.nullable(),
  workspace: absolute, workspaceIdentity: z.string().uuid(), service: serviceSettingsSchema.nullable(),
}).strict();
export type Installation = z.infer<typeof installationSchema>;
export type InstallationFacts = Pick<Installation, 'home' | 'owner' | 'nodeExecutable' | 'releases'>;

export function installationPath(env: Readonly<Record<string, string | undefined>>): string {
  return absolutePath(join(userConfigDirectory(env), 'installation.json'));
}
const RECORD_REPAIR = 'Stop serve before changing it; see skills/alpacawork/references/troubleshoot.md#installation-record';
function parse(data: Buffer): Installation {
  try {
    let record: Record<string, unknown> = JSON.parse(data.toString('utf8'));
    const steps = stepsFrom(record.version);
    if (!steps) throw new Error('Unsupported installation version');
    for (const step of steps) record = { ...step.apply(record), version: step.to };
    return installationSchema.parse(record);
  } catch (cause) { throw new Problem(PROBLEM_CODE.invalidInput, `Invalid installation record; inspect it before selecting a workspace. ${RECORD_REPAIR}`, undefined,
    { cause, reason: { kind: 'installation_record_invalid' } }); }
}
/** Installation identity accepts the DB Owner's known migration prefixes without advancing them. */
export function workspaceIdentity(root: string): string {
  return z.string().uuid().parse(readControlWorkspaceIdentity(root, { busyTimeoutMs: 1000 }));
}
function assertInstallationUser(record: Installation): void {
  if (record.owner !== platform.user.owner()) throw new Problem(PROBLEM_CODE.unsafePath, `Installation belongs to another user. ${RECORD_REPAIR}`, undefined,
    { reason: { kind: 'installation_user_mismatch' } });
}
export function assertInstallationIdentity(
  record: Installation,
  readIdentity: (root: string) => string = workspaceIdentity,
): void {
  assertInstallationUser(record);
  try {
    if (readIdentity(record.workspace) === record.workspaceIdentity) return;
  } catch (cause) {
    throw new Problem(PROBLEM_CODE.conflict, `Recorded workspace is missing or unreadable: ${record.workspace}. ${RECORD_REPAIR}`, undefined,
      { cause, reason: { kind: 'installation_workspace_changed', path: record.workspace } });
  }
  throw new Problem(PROBLEM_CODE.conflict, `Recorded workspace identity changed: ${record.workspace}. ${RECORD_REPAIR}`, undefined,
    { reason: { kind: 'installation_workspace_changed', path: record.workspace } });
}
export class InstallationStore {
  readonly path: string;
  private readonly lockPath: string;
  constructor(path: string) { this.path = absolutePath(path); this.lockPath = join(dirname(this.path), 'installation.lock'); }
  prepareDirectory(home: string, expected: Installation | null): void {
    assertProductDirectory(dirname(this.path), home);
    if (JSON.stringify(this.read()) !== JSON.stringify(expected))
      throw new Problem(PROBLEM_CODE.conflict, 'Installation record changed after confirmation; inspect before retrying', undefined,
        { reason: { kind: 'installation_record_changed' } });
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
  }
  read(): Installation | null {
    let data: Buffer;
    try { data = readFileSync(this.path); }
    catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
    try {
      if (data.length > 16 * 1024) throw new Error('Installation record is too large');
      const record = parse(data); assertInstallationUser(record); return record;
    } catch (cause) { throw new Problem(PROBLEM_CODE.readFailed,
      `Cannot read installation: ${this.path}: ${cause instanceof Error ? cause.message : String(cause)}`, undefined,
      { cause, reason: { kind: 'installation_record_unavailable', path: this.path, cause: faultReason(cause) } }); }
  }
  /** The lock is never unlinked: all concurrent setup invocations lock the same OS file. */
  async locked<T>(
    work: (record: Installation | null, publish: (next: Installation) => void) => Promise<T>,
    options?: { readIdentity?: (root: string) => string },
  ): Promise<T> {
    this.read();
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const lock = openSync(this.lockPath, constants.O_RDWR | constants.O_CREAT, 0o600);
    try {
      if (!tryLock(lock)) throw new Problem(PROBLEM_CODE.conflict, 'Another installation operation is running; retry after it finishes', undefined,
        { reason: { kind: 'installation_busy' } });
      const before = this.read();
      return await work(before, next => {
        const record = installationSchema.parse(next); assertInstallationIdentity(record, options?.readIdentity);
        const check = () => {
          if (JSON.stringify(this.read()) !== JSON.stringify(before))
            throw new Problem(PROBLEM_CODE.conflict, 'Installation record changed; inspect before retrying', undefined,
              { reason: { kind: 'installation_record_changed' } });
        };
        check();
        const temporary = join(dirname(this.path), `.installation-${randomUUID()}.tmp`);
        let published = false;
        try {
          const file = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
          try {
            platform.user.restrictPrivate(temporary);
            writeFileSync(file, JSON.stringify(record) + '\n');
            platform.files.syncFile(file);
          } finally { closeSync(file); }
          this.checkpoint('before_publish'); check();
          platform.files.replace(temporary, this.path); published = true;
          this.checkpoint('after_publish');
          platform.files.syncDirectory(dirname(this.path));
          if (JSON.stringify(this.read()) !== JSON.stringify(record)) throw new Error('Installation verification failed');
        } catch (cause) {
          if (published) throw new Problem(PROBLEM_CODE.saveUnconfirmed, `Installation may have been saved: ${this.path}; inspect before retrying`, undefined,
            { cause, reason: { kind: 'installation_save_unconfirmed', path: this.path } });
          throw cause;
        } finally { try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; } }
      });
    } finally { closeSync(lock); }
  }
  checkpoint(_point: 'before_publish' | 'after_publish'): void { /* Process termination seam. */ }
}
