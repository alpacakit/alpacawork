/**
 * Watches one path, whatever stands there: a folder with everything below it, one file, or nothing yet. A folder that
 * appears, is replaced or goes away is followed through its nearest existing parent.
 */
import { lstatSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { WorkspaceWatch } from '../receiver/workspace-watch.js';
import { PLACE_FOLDERS, skippedFolder } from './places.js';

/** Folders all places may spend together; a place that finds none left is read at the next sweep instead. */
export type FolderBudget = { left: number };

export class PathWatch {
  private parent: FSWatcher | null = null;
  private tree: WorkspaceWatch | null = null;
  private identity: string | null = null;
  private folders = new Set<string>();
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  /** `changed` names what changed relative to the path; undefined asks for a whole look. */
  constructor(private readonly path: string, private readonly changed: (relative?: string) => void,
    private readonly budget: FolderBudget, private readonly skips: (relative: string) => boolean = () => false) { this.follow(); }

  private follow(): void {
    if (this.closed) return;
    this.parent?.close(); this.parent = null;
    let at = this.path, name: string;
    do { name = basename(at); at = dirname(at); } while (dirname(at) !== at && !lstatSync(at, { throwIfNoEntry: false })?.isDirectory());
    const nearest = at === dirname(this.path);
    try {
      this.parent = watch(at, { recursive: false }, (_event, file) => {
        if (file !== null && file !== name) return;
        if (!nearest) this.follow();
        this.standing();
      });
      this.parent.on('error', () => this.later());
    } catch { this.later(); }
    this.standing(true);
  }

  /** The system may have no watch to give now; the sweeps read the place meanwhile. */
  private later(): void {
    this.parent?.close(); this.parent = null;
    if (!this.closed) this.retry ??= setTimeout(() => { this.retry = undefined; this.follow(); }, 60_000);
  }

  /** Looks at what stands at the path now, and watches below it when it is a folder. */
  private standing(first = false): void {
    const stat = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
    const identity = stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
    if (identity !== this.identity) {
      void this.tree?.close();
      this.give();
      this.identity = identity;
      this.tree = identity === null ? null : new WorkspaceWatch(this.path, relative => this.changed(relative), {
        covers: relative => this.covers(relative),
        diagnostic: entry => { if (entry.state === 'degraded' && entry.code !== 'ENOENT') console.error(JSON.stringify({ changeWatch: { path: this.path, ...entry } })); },
      });
      if (!first) this.changed();
    } else if (identity === null && !first) this.changed();
  }

  private covers(relative: string): boolean {
    if (this.folders.has(relative)) return true;
    if (skippedFolder(basename(relative)) || this.skips(relative) || this.folders.size >= PLACE_FOLDERS || this.budget.left <= 0) return false;
    this.folders.add(relative); this.budget.left--;
    return true;
  }
  private give(): void { this.budget.left += this.folders.size; this.folders = new Set(); }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.parent?.close(); void this.tree?.close();
    this.give();
  }
}

/** Watches the names in one folder that is already there; null when it cannot be watched. */
export function watchFolder(folder: string, changed: (name: string | null) => void): { close: () => void } | null {
  try {
    const watcher = watch(folder, { recursive: false }, (_event, name) => changed(name));
    watcher.on('error', () => watcher.close());
    return watcher;
  } catch { return null; }
}
export const gitLogFolder = (gitDir: string) => join(gitDir, 'logs');
