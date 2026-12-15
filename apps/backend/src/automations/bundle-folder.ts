import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { projectIdSchema } from '@alpacawork/contract/fields';
import {
  AUTOMATION_FOLDER_LIMITS, automationFolderFilePathSchema, automationFolderPath, automationOperations,
  type AutomationOperationInput,
} from '@alpacawork/contract/automation-program';
import { FileJournal, checkAutomationFolderSize, fileDigest } from '../control/file-journal.js';
import { AlpacaworkError, FolderSnapshotConflict } from './bundle-ipc.js';
import { bundleProject } from './bundle-run-scope.js';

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

export const projectFolderSnapshotSchema = z.strictObject({
  project: projectIdSchema,
  files: z.array(z.tuple([automationFolderFilePathSchema, z.string().nullable()])),
  list: z.string().nullable(),
});
export type ProjectFolderSnapshot = z.infer<typeof projectFolderSnapshotSchema>;
export const folderSnapshotSchema = z.strictObject({
  defaultProject: projectIdSchema.nullable(),
  projects: z.array(projectFolderSnapshotSchema).min(1),
});
export type FolderSnapshot = z.infer<typeof folderSnapshotSchema>;
const listDigest = (files: readonly FolderFile[]) => fileDigest(Buffer.from(JSON.stringify(files)));

export function assertFolderSnapshot(
  db: DatabaseSync,
  root: string,
  automation: string,
  defaultProject: string | null,
  scopeProject: string | null,
  snapshot: FolderSnapshot | null,
) {
  if (!snapshot) return;
  if (defaultProject !== snapshot.defaultProject) throw new FolderSnapshotConflict();
  const journal = new FileJournal(root);
  let matches: boolean;
  try {
    matches = snapshot.projects.every(entry => {
      if (scopeProject !== null && entry.project !== scopeProject) return false;
      bundleProject(db, entry.project);
      return (entry.list === null || listDigest(journal.listAutomationFolder(db, entry.project, automation)) === entry.list) &&
        entry.files.every(([path, digest]) => journal.readAutomationFile(db, entry.project, automation, path).digest === digest);
    });
  } catch (cause) {
    throw new FolderSnapshotConflict({ cause });
  }
  if (!matches) throw new FolderSnapshotConflict();
}

export class BundleFolder {
  readonly journal: FileJournal;
  private readonly overlays = new Map<string, Map<string, FolderRead & FolderFile>>();
  private readonly reads = new Map<string, Map<string, string | null>>();
  private readonly listed = new Map<string, string>();
  private readonly trialSnapshots: Map<string, ProjectFolderSnapshot>;
  private readonly trialDefaultProject: string | null;
  private hasTrialSnapshot: boolean;

  constructor(
    root: string,
    private readonly defaultProject: Project | null,
    private readonly scopeProject: Project | null,
    private readonly automation: Automation | null,
    readonly preview: boolean,
    trialSnapshot: FolderSnapshot | null = null,
  ) {
    this.journal = new FileJournal(root);
    this.hasTrialSnapshot = trialSnapshot !== null;
    this.trialDefaultProject = trialSnapshot?.defaultProject ?? null;
    this.trialSnapshots = new Map(trialSnapshot?.projects.map(entry => [entry.project, entry]) ?? []);
  }

  trialConflict: FolderSnapshotConflict | null = null;

  checkTrial(db: DatabaseSync): void {
    if (this.trialConflict) throw this.trialConflict;
    if (!this.hasTrialSnapshot || this.trialSnapshots.size === 0) return;
    try {
      assertFolderSnapshot(db, this.journal.root, this.automation!.id, this.defaultProject?.id ?? null,
        this.scopeProject?.id ?? null, { defaultProject: this.trialDefaultProject, projects: [...this.trialSnapshots.values()] });
    } catch (error) {
      if (error instanceof FolderSnapshotConflict) this.trialConflict = error;
      throw error;
    }
  }

  acceptTrialWrite(projectId: string): void {
    this.trialSnapshots.delete(projectId);
    if (this.trialSnapshots.size === 0) this.hasTrialSnapshot = false;
  }

  resolveProject(db: DatabaseSync, name: FolderOperation, projectId?: string): Project {
    if (this.automation === null && !this.preview)
      throw new AlpacaworkError('forbidden', name, 'This automation execution has no project folder');
    if (projectId === undefined) {
      if (this.defaultProject === null)
        throw new AlpacaworkError('invalid', name, 'Specify projectId for a global automation without a task event');
      return this.defaultProject;
    }
    if (this.scopeProject !== null) {
      if (projectId !== this.scopeProject.id)
        throw new AlpacaworkError('forbidden', name, 'Only this automation’s project folder can be used');
      return this.scopeProject;
    }
    if (this.defaultProject !== null && projectId === this.defaultProject.id) return this.defaultProject;
    return { id: projectId, uuid: bundleProject(db, projectId) };
  }

  locationFor(project: Project): { projectId: string; path: string } | null {
    return this.automation ? { projectId: project.id, path: automationFolderPath(this.automation.id) } : null;
  }

  private baseList(db: DatabaseSync, location: { projectId: string; path: string } | null) {
    return location ? this.journal.listAutomationFolder(db, location.projectId, this.automation!.id) : [];
  }

  private merged(projectId: string, base: FolderFile[]) {
    const files = new Map(base.map(file => [file.path, file]));
    const overlay = this.overlays.get(projectId);
    if (overlay) {
      for (const { path, bytes, digest, updatedAt } of overlay.values()) files.set(path, { path, bytes, digest, updatedAt });
    }
    return [...files.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  private readFor(db: DatabaseSync, project: Project, path: string): FolderRead {
    const simulated = this.overlays.get(project.id)?.get(path);
    if (simulated) return { path, content: simulated.content, digest: simulated.digest };
    const location = this.locationFor(project);
    const file = location ? this.journal.readAutomationFile(db, location.projectId, this.automation!.id, path)
      : { path, content: null, digest: null };
    if (this.preview && location) {
      let projectReads = this.reads.get(project.id);
      if (!projectReads) { projectReads = new Map(); this.reads.set(project.id, projectReads); }
      if (!projectReads.has(path)) projectReads.set(path, file.digest);
    }
    return file;
  }

  list(db: DatabaseSync, projectId?: string) {
    const project = this.resolveProject(db, 'folder.list', projectId);
    this.checkTrial(db);
    const location = this.locationFor(project);
    const base = this.baseList(db, location);
    if (this.preview && location && !this.listed.has(project.id)) this.listed.set(project.id, listDigest(base));
    return { location, files: this.merged(project.id, base) };
  }

  get(db: DatabaseSync, path: string, projectId?: string): FolderRead {
    const project = this.resolveProject(db, 'folder.get', projectId);
    this.checkTrial(db);
    return this.readFor(db, project, path);
  }

  snapshot(): FolderSnapshot | null {
    if (!this.automation) return null;
    const projectIds = [...new Set([...this.reads.keys(), ...this.listed.keys()])].sort();
    if (projectIds.length === 0) return null;
    return {
      defaultProject: this.defaultProject?.id ?? null,
      projects: projectIds.map(project => ({
        project,
        files: [...(this.reads.get(project) ?? [])],
        list: this.listed.get(project) ?? null,
      })),
    };
  }

  plan(db: DatabaseSync, name: FolderWriteOperation, input: AutomationOperationInput<FolderWriteOperation>): { project: Project; bytes: Buffer; result: FolderWrite } {
    const project = this.resolveProject(db, name, input.projectId);
    this.checkTrial(db);
    const current = this.readFor(db, project, input.path);
    if (current.digest !== input.expectedDigest)
      throw new AlpacaworkError('conflict', name, 'The file changed; read it before writing again');
    const content = 'edits' in input ? applyEdits(current.content!, input.edits) : input.content;
    const bytes = Buffer.from(content);
    const result = { path: input.path, bytes: bytes.length, digest: fileDigest(bytes), preview: this.preview };
    if (this.preview) {
      const location = this.locationFor(project);
      const files = new Map(this.merged(project.id, this.baseList(db, location)).map(file => [file.path, file.bytes]));
      checkAutomationFolderSize(files, result.path, result.bytes);
      let overlay = this.overlays.get(project.id);
      if (!overlay) { overlay = new Map(); this.overlays.set(project.id, overlay); }
      overlay.set(result.path, { ...result, content, updatedAt: new Date().toISOString() });
    }
    return { project, bytes, result };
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
