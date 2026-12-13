import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import {
  AUTOMATION_FOLDER_LIMITS, automationFolderFilePathSchema, automationFolderPath, automationOperations,
  type AutomationOperationInput,
} from '@alpacawork/contract/automation-program';
import { FileJournal, checkAutomationFolderSize, fileDigest } from '../control/file-journal.js';
import { AlpacaworkError } from './bundle-ipc.js';

export const folderTools = ['list', 'get', 'put', 'edit'] as const;
export type FolderTool = typeof folderTools[number];
export type FolderOperation = `folder.${FolderTool}`;
export type FolderWriteOperation = Extract<FolderOperation, 'folder.put' | 'folder.edit'>;
export const isFolderWrite = (name: string): name is FolderWriteOperation => name === 'folder.put' || name === 'folder.edit';
export type FolderWrite = z.output<typeof automationOperations['folder.put']['output']>;
type FolderFile = z.output<typeof automationOperations['folder.list']['output']>['files'][number];
type FolderRead = z.output<typeof automationOperations['folder.get']['output']>;
type Project = { id: string; uuid: string };
type Automation = { id: string };

export const folderSnapshotSchema = z.strictObject({
  project: z.string(),
  files: z.array(z.tuple([automationFolderFilePathSchema, z.string().nullable()])),
  list: z.string().nullable(),
});
export type FolderSnapshot = z.infer<typeof folderSnapshotSchema>;
const listDigest = (files: readonly FolderFile[]) => fileDigest(Buffer.from(JSON.stringify(files)));

export function assertFolderSnapshot(db: DatabaseSync, root: string, automation: string, project: string | null, snapshot: FolderSnapshot | null) {
  if (!snapshot) return;
  const journal = new FileJournal(root);
  const conflict = () => new Problem(PROBLEM_CODE.conflict, 'The automation folder changed; run the preview again');
  if (project !== snapshot.project) throw conflict();
  try {
    if (snapshot.list !== null && listDigest(journal.listAutomationFolder(db, project, automation)) !== snapshot.list ||
      snapshot.files.some(([path, digest]) => journal.readAutomationFile(db, project, automation, path).digest !== digest))
      throw conflict();
  } catch (error) {
    if (error instanceof Problem && error.code === PROBLEM_CODE.conflict) throw error;
    throw conflict();
  }
}

export class BundleFolder {
  readonly journal: FileJournal;
  readonly location: { projectId: string; path: string } | null;
  private readonly overlay = new Map<string, FolderRead & FolderFile>();
  private readonly reads = new Map<string, string | null>();
  private listed: string | null = null;

  constructor(root: string, private readonly project: Project | null, private readonly automation: Automation | null,
    readonly preview: boolean, private trialSnapshot: FolderSnapshot | null = null) {
    this.journal = new FileJournal(root);
    this.location = project && automation ? { projectId: project.id, path: automationFolderPath(automation.id) } : null;
  }

  trialConflict: Problem | null = null;

  checkTrial(db: DatabaseSync): void {
    if (this.trialConflict) throw this.trialConflict;
    if (!this.trialSnapshot) return;
    try {
      assertFolderSnapshot(db, this.journal.root, this.automation!.id, this.project?.id ?? null, this.trialSnapshot);
    } catch (error) {
      if (error instanceof Problem && error.code === PROBLEM_CODE.conflict) this.trialConflict = error;
      throw error;
    }
  }

  acceptTrialWrite(): void {
    this.trialSnapshot = null;
  }

  requireProject(name: FolderOperation | 'ai.ask'): Project {
    if (this.project === null || this.automation === null && !this.preview)
      throw new AlpacaworkError('forbidden', name, 'This automation execution has no project folder');
    return this.project;
  }

  private baseList(db: DatabaseSync) {
    return this.location ? this.journal.listAutomationFolder(db, this.location.projectId, this.automation!.id) : [];
  }

  private merged(base: FolderFile[]) {
    const files = new Map(base.map(file => [file.path, file]));
    for (const { path, bytes, digest, updatedAt } of this.overlay.values()) files.set(path, { path, bytes, digest, updatedAt });
    return [...files.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  list(db: DatabaseSync) {
    this.requireProject('folder.list');
    this.checkTrial(db);
    const base = this.baseList(db);
    if (this.preview) this.listed ??= listDigest(base);
    return { location: this.location, files: this.merged(base) };
  }

  get(db: DatabaseSync, path: string): FolderRead {
    this.requireProject('folder.get');
    this.checkTrial(db);
    const simulated = this.overlay.get(path);
    if (simulated) return { path, content: simulated.content, digest: simulated.digest };
    const file = this.location ? this.journal.readAutomationFile(db, this.location.projectId, this.automation!.id, path)
      : { path, content: null, digest: null };
    if (this.preview && !this.reads.has(path)) this.reads.set(path, file.digest);
    return file;
  }

  snapshot(): FolderSnapshot | null {
    if (!this.location || this.reads.size === 0 && this.listed === null) return null;
    return { project: this.location.projectId, files: [...this.reads], list: this.listed };
  }

  plan(db: DatabaseSync, name: FolderWriteOperation, input: AutomationOperationInput<FolderWriteOperation>): { bytes: Buffer; result: FolderWrite } {
    const current = this.get(db, input.path);
    if (current.digest !== input.expectedDigest)
      throw new AlpacaworkError('conflict', name, 'The file changed; read it before writing again');
    const content = 'edits' in input ? applyEdits(current.content!, input.edits) : input.content;
    const bytes = Buffer.from(content);
    const result = { path: input.path, bytes: bytes.length, digest: fileDigest(bytes), preview: this.preview };
    if (this.preview) {
      const files = new Map(this.merged(this.baseList(db)).map(file => [file.path, file.bytes]));
      checkAutomationFolderSize(files, result.path, result.bytes);
      this.overlay.set(result.path, { ...result, content, updatedAt: new Date().toISOString() });
    }
    return { bytes, result };
  }
}

function applyEdits(text: string, edits: AutomationOperationInput<'folder.edit'>['edits']): string {
  const { edits: maxEdits, fileBytes } = AUTOMATION_FOLDER_LIMITS;
  const bytes = edits.reduce((total, edit) => total + Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText), 0);
  if (edits.length > maxEdits || bytes > fileBytes)
    throw new AlpacaworkError('limit', 'folder.edit', 'Edits are limited to 20 replacements and 64 KiB of text');
  for (const { oldText, newText } of edits) {
    const start = oldText ? text.indexOf(oldText) : text.length;
    if (start === -1 || oldText && text.indexOf(oldText, start + 1) !== -1)
      throw new AlpacaworkError('invalid', 'folder.edit', 'Each non-empty oldText must occur exactly once');
    text = text.slice(0, start) + newText + text.slice(start + oldText.length);
    if (Buffer.byteLength(text) > fileBytes)
      throw new AlpacaworkError('limit', 'folder.edit', 'Automation text files are limited to 64 KiB');
  }
  return text;
}
