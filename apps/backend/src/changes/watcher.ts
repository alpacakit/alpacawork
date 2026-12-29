/**
 * Finds what changes in the places the groups name. A notice from the file system only says when to look; what changed
 * comes from the files and from Git, and who changed it from the running agents' output and the server's own word. Every trigger (a notice, an
 * agent's end, a start of the server, a list being opened) leads to the same look, and what it finds is recorded
 * before it counts as seen.
 */
import { basename, join, relative } from 'node:path';
import { faultReason } from '@alpacawork/core';
import { managedSkillsRoot } from '@alpacawork/core/installed-skills';
import { isCommitRef, type ChangeGroupRecord } from '@alpacawork/contract';
import { worktreeTarget, type ChangeBatch, type FoundCommit, type WatchedState } from '../control/file-changes.js';
import type { GitRef } from '../control/git-refs.js';
import { FileReader } from './file-reader.js';
import { commitFacts, ignoredFolders, ignoredPaths, knownCommits, loggedCommits, pullRequestMerges, remoteOf, uncommitted, workCopies, type LoggedCommit } from './git.js';
import { gitLogFolder, PathWatch, watchFolder, type FolderBudget } from './path-watch.js';
import { canonicalPath, entryAt, groupPlaces, isGone, outermost, slashed, subjectOf, within, workCopyOf, type Place, type WorkCopy } from './places.js';
import { Writers, type PressedWrite, type Span, type Writer } from './writers.js';

/** A burst of notices becomes one look, and changes that never pause are still looked at this often. */
const PAUSE_MS = 1_000, LONGEST_MS = 5_000;
/** When a change without a writer is looked up again: the agent's output can come after the change it accounts for. */
const LOOK_UP_AGAIN = [4_000, 30_000, 5 * 60_000];
const FOLDERS = 10_000;
/** The most files kept for one commit or one work copy's place. */
const FILES_KEPT = 3_000;
/** How long a place in Git is still watched once no group names it, so one had back goes on where it was. */
const LEAVING_MS = 5 * 60_000;
const DEPLOYED_WITHIN = 60_000;
const PARALLEL = 4;

export type WatchSetup = {
  groups: { records: ChangeGroupRecord[]; paths: string[] }[];
  /** Each project's code location. */
  projects: { id: string; path: string }[];
};
type Watch = { close: () => void };
type Copy = { copy: WorkCopy; states: Map<string, Record<string, string>>; watches: Watch[] };
type Repository = { main: string; common: string; places: string[]; copies: Map<string, Copy>; ignored: Set<string>; watches: Watch[] };
type Unwritten = { kind: 'skill' | 'file' | 'git'; target: string; at: number; paths: { path: string; span: Span }[]; tries: number; due: number };

const emptyBatch = (): ChangeBatch => ({ started: [], stopped: [], baseline: [], contents: [], files: [], commits: [], states: [], logs: [],
  gone: [], refs: [], named: [] });

export class ChangeWatcher {
  private places: Place[] = [];
  private projects: WatchSetup['projects'] = [];
  private fileRoots = new Map<string, Watch>();
  private repositories = new Map<string, Repository>();
  private readonly budget: FolderBudget = { left: FOLDERS };
  private readonly writers: Writers;
  private readonly files: FileReader;
  private readonly since: Map<string, number>;
  /** By work copy: the last line read of its commit log, and what it had not committed in each place. */
  private readonly logs: Map<string, string | null>;
  private readonly states: Map<string, Map<string, Record<string, string>>>;
  private readonly waiting = new Map<string, { first: number; paths: Set<string> | null; timer: ReturnType<typeof setTimeout> }>();
  /** The places in Git no group names any more, by when they stop being watched. */
  private readonly leaving = new Map<string, number>();
  private unwritten: Unwritten[] = [];
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: {
    root: string; home: string;
    setup: () => WatchSetup;
    state: WatchedState;
    /** Every Git reference in the history whose files are not known yet, with when it was recorded. */
    unresolved: () => { ref: string; sha: string | null; at: number }[];
    save: (batch: ChangeBatch) => Promise<boolean>;
  }) {
    this.writers = new Writers(options.root);
    this.files = new FileReader(options.state.files);
    this.since = new Map(options.state.places);
    this.logs = new Map(options.state.logs);
    this.states = options.state.states;
  }

  /** Known at once, so that a look under way already finds it. */
  pressed(write: PressedWrite): void { this.writers.press(write); }

  /** Work goes one piece at a time, so what one look records is what the next compares with. */
  private queue(work: () => Promise<void>): Promise<void> {
    return this.tail = this.tail.then(async () => {
      if (this.closed) return;
      try { await work(); } catch (error) { if (!this.closed) console.error('A look for changed files failed', faultReason(error), error); }
    });
  }

  private notice(unit: string, path: string | null, look: (paths: string[] | null) => Promise<void>): void {
    if (this.closed) return;
    const now = Date.now(), held = this.waiting.get(unit);
    if (held) clearTimeout(held.timer);
    const first = held?.first ?? now, paths = path === null || held && held.paths === null ? null : (held?.paths ?? new Set<string>()).add(path);
    const timer = setTimeout(() => {
      this.waiting.delete(unit);
      void this.queue(() => look(paths && [...paths]));
    }, Math.max(0, Math.min(now + PAUSE_MS, first + LONGEST_MS) - now));
    this.waiting.set(unit, { first, paths, timer });
  }

  /** Read the groups again and look everywhere: after a start, a change to a group, an agent's end, or a list opening. */
  sweep(): Promise<void> {
    return this.queue(async () => {
      await this.setPlaces();
      await this.lookAtFiles(null);
      const copies = [...this.repositories.values()].flatMap(repository => [...repository.copies.values()].map(copy => ({ repository, copy })));
      let next = 0;
      const looked: ChangeBatch[] = [], settle: (() => void)[] = [];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < copies.length && !this.closed) {
          const { repository, copy } = copies[next++]!;
          try { const found = await this.lookAtCopy(repository, copy); if (found) { looked.push(found.batch); settle.push(found.settle); } }
          catch (error) { console.error('A work copy could not be read for the change history', copy.copy.top, faultReason(error)); }
        }
      }));
      if (looked.length && await this.options.save(joined(looked))) for (const done of settle) done();
      await this.resolveReferences();
      await this.lookUpWriters();
    });
  }

  // -------------------------------------------------------------------------
  // Places

  private async setPlaces(): Promise<void> {
    const { groups, projects } = this.options.setup(), now = Date.now();
    this.projects = projects.map(({ id, path }) => ({ id, path: canonicalPath(path) }));
    const environment = { home: this.options.home, projects: projects.map(({ path }) => path) };
    const places = new Map<string, Place>();
    for (const group of groups) for (const place of groupPlaces(group, environment)) if (!places.has(place.path)) places.set(place.path, place);
    this.places = [...places.values()];
    const named = outermost(places.keys()), roots = [...named, ...this.stillWatched(named, now)], inFiles: string[] = [], inCopies = new Map<string, { copy: WorkCopy; places: string[] }>();
    for (const root of roots) {
      const copy = workCopyOf(root);
      if (!copy) { inFiles.push(root); continue; }
      const held = inCopies.get(copy.top) ?? { copy, places: [] };
      held.places.push(root); inCopies.set(copy.top, held);
    }
    const inGit: typeof inCopies = new Map();
    for (const { copy, places: held } of inCopies.values()) {
      const inside = new Map(held.map(root => [root, slashed(relative(copy.top, root))]));
      const ignored = await ignoredPaths(copy, [...inside.values()].filter(Boolean));
      const kept = held.filter(root => !ignored.has(inside.get(root)!));
      inFiles.push(...held.filter(root => !kept.includes(root)));
      if (kept.length) inGit.set(copy.main, { copy, places: [...inGit.get(copy.main)?.places ?? [], ...kept] });
    }

    // A place Git ignores from now on ends in Git, and starts as files with what they hold.
    const wereInGit = new Set([...[...this.repositories.values()].flatMap(repository => repository.places), ...[...this.states.values()].flatMap(states => [...states.keys()])]);
    const moved = inFiles.filter(root => this.since.has(root) && wereInGit.has(root));
    const batch = emptyBatch(), fresh = [...roots.filter(root => !this.since.has(root)), ...moved];
    batch.started = fresh.map(path => ({ path, since: now }));
    batch.stopped = [...[...this.since.keys()].filter(path => !roots.includes(path)), ...moved];
    // A file that was in one place and is now in another goes on from what it held.
    for (const path of batch.stopped) {
      this.fileRoots.get(path)?.close(); this.fileRoots.delete(path);
      batch.baseline.push(...this.files.drop(path, inFiles));
    }
    const began = this.files.look(inFiles.filter(root => fresh.includes(root)));
    const met = began.changes.filter(({ before }) => before === null);
    this.files.forget(began.changes.filter(({ before }) => before !== null));
    batch.baseline.push(...met.map(({ path, after }) => ({ path, digest: after })));
    batch.contents = began.contents;
    for (const [main, repository] of this.repositories) if (!inGit.has(main)) { closeRepository(repository); this.repositories.delete(main); }
    const settle: (() => void)[] = [];
    for (const [main, { copy, places: held }] of inGit) {
      const before = this.repositories.get(main);
      if (before && before.places.join('\0') !== held.join('\0')) { closeRepository(before); this.repositories.delete(main); }
      const repository = this.repositories.get(main) ?? { main, common: copy.common, places: held, copies: new Map(), ignored: new Set(), watches: [] };
      if (!this.repositories.has(main)) {
        this.repositories.set(main, repository);
        repository.ignored = await ignoredFolders({ ...copy, top: main }, held.map(place => slashed(relative(main, place)) || '.')).catch(() => new Set<string>());
      }
      batch.gone.push(...this.setCopies(repository));
      // What was already committed or uncommitted when a place was added is no change found by watching it.
      const added = held.filter(place => fresh.includes(place));
      if (added.length) for (const item of repository.copies.values()) {
        if (!this.logs.get(item.copy.top)) {
          const { last } = loggedCommits(item.copy, null, now);
          if (last !== null) { batch.logs.push({ copy: item.copy.top, line: last }); settle.push(() => { this.logs.set(item.copy.top, last); }); }
        }
        const states = await this.copyStates(repository, item, added).catch(() => null);
        for (const [place, files] of states ?? []) {
          batch.states.push({ copy: item.copy.top, place, target: worktreeTarget(item.copy.top, place), title: this.titleOf(place), project: null,
            state: files, files: Object.keys(files).map(path => `${main}/${path}`), at: null, writer: null });
          settle.push(() => item.states.set(place, files));
        }
      }
    }
    if (batch.started.length || batch.stopped.length || batch.gone.length) {
      if (!await this.options.save(batch)) { this.files.forget(met); throw new Error('The watched places could not be recorded'); }
      for (const path of batch.stopped) {
        this.since.delete(path); this.leaving.delete(path);
        for (const states of this.states.values()) states.delete(path);
      }
      for (const { path } of batch.started) this.since.set(path, now);
      this.files.accept(met);
      for (const done of settle) done();
    }
    for (const root of inFiles) if (!this.fileRoots.has(root)) this.fileRoots.set(root, new PathWatch(root, path => {
      this.notice('files', path === undefined ? null : `${root}/${path}`, paths => this.lookAtFiles(paths));
      if (path !== undefined && !path.includes('/')) this.linked(root);
    }, this.budget));
    for (const root of [...this.fileRoots.keys()]) if (!inFiles.includes(root)) { this.fileRoots.get(root)!.close(); this.fileRoots.delete(root); }
    for (const repository of this.repositories.values()) this.watchCopies(repository);
  }

  /** Places in Git that no group names now but one did moments ago, apart from those named. */
  private stillWatched(named: readonly string[], now: number): string[] {
    const inGit = new Set([...this.repositories.values()].flatMap(repository => repository.places));
    const left = [...this.since.keys()].filter(path => inGit.has(path) && workCopyOf(path)
      && !named.some(root => within(path, root) || within(root, path)));
    for (const path of this.leaving.keys()) if (!left.includes(path)) this.leaving.delete(path);
    for (const path of left) if (!this.leaving.has(path)) {
      this.leaving.set(path, now + LEAVING_MS);
      this.later(LEAVING_MS + 1_000, () => this.setPlaces());
    }
    return left.filter(path => this.leaving.get(path)! > now);
  }

  /** A link added to or taken from a skills folder changes where skills are. */
  private linked(root: string): void {
    if (this.places.some(place => place.holds === 'skills' && place.path === root)) this.notice('places', null, () => this.setPlaces());
  }

  private setCopies(repository: Repository): string[] {
    const found = new Map(workCopies(repository.main, repository.common).map(copy => [slashed(copy.top), copy])), gone: string[] = [];
    for (const [top, item] of repository.copies) if (!found.has(top)) {
      item.watches.forEach(watch => watch.close()); repository.copies.delete(top); this.states.delete(top); this.logs.delete(top); gone.push(top);
    }
    for (const top of this.logs.keys()) if (!found.has(top) && !gone.includes(top) && this.repositoryOf(top) === null && isGone(top))
      { this.logs.delete(top); this.states.delete(top); gone.push(top); }
    for (const [top, copy] of found) if (!repository.copies.has(top)) {
      const states = this.states.get(top) ?? new Map<string, Record<string, string>>();
      this.states.set(top, states);
      repository.copies.set(top, { copy: { ...copy, top }, states, watches: [] });
    }
    return gone;
  }
  private repositoryOf(top: string): Repository | null {
    for (const repository of this.repositories.values()) if (repository.copies.has(top)) return repository;
    return null;
  }

  private watchCopies(repository: Repository): void {
    if (!repository.watches.length) {
      const recount = () => this.notice(`copies:${repository.main}`, null, async () => {
        const gone = this.setCopies(repository);
        if (gone.length) await this.options.save({ ...emptyBatch(), gone });
        this.watchCopies(repository);
      });
      const common = watchFolder(repository.common, name => {
        if (name !== null && name !== 'worktrees') return;
        repository.watches.forEach(watch => watch.close()); repository.watches = [];
        recount();
      });
      const copies = watchFolder(join(repository.common, 'worktrees'), recount);
      repository.watches = [common, copies].filter(watch => watch !== null);
    }
    // The copies in use come first, so they are watched when there are more folders than can be.
    const used = (item: Copy) => entryAt(join(gitLogFolder(item.copy.gitDir), 'HEAD'))?.mtimeMs ?? 0;
    for (const item of [...repository.copies.values()].filter(item => !item.watches.length).sort((a, b) => used(b) - used(a))) {
      const top = item.copy.top, look = () => this.notice(top, null, async () => {
        const found = await this.lookAtCopy(repository, item);
        if (found && await this.options.save(found.batch)) found.settle();
      });
      const log = watchFolder(gitLogFolder(item.copy.gitDir), name => { if (name === null || name.startsWith('HEAD')) look(); });
      item.watches = [...log ? [log] : [], ...repository.places.map(place => {
        const inside = slashed(relative(repository.main, place));
        return new PathWatch(join(top, inside), path => {
          look();
          if (top === repository.main && path !== undefined && !path.includes('/')) this.linked(place);
        }, this.budget, path => repository.ignored.has(inside ? `${inside}/${path}` : path));
      })];
    }
  }

  // -------------------------------------------------------------------------
  // Files outside Git

  private deployed(path: string, at: number): boolean {
    const skills = managedSkillsRoot(this.options.home);
    if (!within(path, slashed(skills))) return false;
    const receipt = entryAt(join(skills, '.alpacawork', 'installed.json'));
    return !!receipt && Math.abs(receipt.ctimeMs - at) < DEPLOYED_WITHIN;
  }

  private async lookAtFiles(paths: string[] | null): Promise<void> {
    const roots = [...this.fileRoots.keys()];
    const { changes, contents } = this.files.look(paths?.filter(path => roots.some(root => within(path, root))) ?? roots);
    if (!changes.length) return;
    await this.writers.refresh();
    const batch = emptyBatch(), found = new Map<string, ChangeBatch['files'][number] & { spans: { path: string; span: Span }[] }>();
    batch.contents = contents;
    for (const change of changes) {
      const subject = subjectOf(change.path, this.places);
      if (!subject) { batch.baseline.push({ path: change.path, digest: change.after }); continue; }
      const writer: Writer | null = this.writers.wrote(change.path, change.span)
        ?? (subject.kind === 'skill' && this.deployed(change.path, change.span.to) ? { actor: 'deploy', task: null } : null);
      const key = JSON.stringify([subject, writer]);
      const held = found.get(key) ?? { ...subject, title: this.titleOf(subject.path), at: 0, writer, files: [], spans: [] };
      held.at = Math.max(held.at, change.span.to);
      held.files.push({ path: change.path, before: change.before, after: change.after });
      held.spans.push({ path: change.path, span: change.span });
      found.set(key, held);
    }
    batch.files = [...found.values()].sort((a, b) => a.at - b.at).map(({ spans: _spans, ...file }) => file);
    if (await this.options.save(batch)) this.files.accept(changes);
    else { this.files.forget(changes); return; }
    for (const item of found.values()) if (!item.writer) this.lookUpLater({ kind: item.kind, target: item.path, at: item.at, paths: item.spans, tries: 0 });
  }

  // -------------------------------------------------------------------------
  // Work copies

  /** What each place in a work copy has uncommitted now: each file with a stamp that moves when it is written. */
  private async copyStates(repository: Repository, item: Copy, places: readonly string[]): Promise<Map<string, Record<string, string>>> {
    const inside = places.map(place => ({ place, inside: slashed(relative(repository.main, place)) }));
    const states = new Map<string, Record<string, string>>(places.map(place => [place, {}]));
    for (const { path, removed } of await uncommitted(item.copy, inside.map(place => place.inside || '.'))) {
      const own = inside.find(place => place.inside === '' || within(path, place.inside));
      if (!own) continue;
      const files = states.get(own.place)!;
      if (Object.keys(files).length >= FILES_KEPT) continue;
      const stat = removed ? undefined : entryAt(join(item.copy.top, path));
      files[path] = stat ? `${stat.size}:${stat.mtimeMs}` : '-';
    }
    return states;
  }

  private titleOf(path: string): string {
    return this.places.find(place => place.path === path)?.title ?? basename(path);
  }

  private projectAt(path: string): string | null {
    let found: { id: string; path: string } | null = null;
    for (const project of this.projects) if (within(path, project.path) && (!found || project.path.length > found.path.length)) found = project;
    return found?.id ?? null;
  }

  private async lookAtCopy(repository: Repository, item: Copy): Promise<{ batch: ChangeBatch; settle: () => void } | null> {
    const { copy } = item, { top } = copy, batch = emptyBatch(), now = Date.now();
    const known = repository.places.filter(place => this.since.has(place));
    const read = this.logs.get(top) ?? null, log = loggedCommits(copy, read, Math.min(...known.map(place => this.since.get(place)!)));
    if (log.last !== read) batch.logs.push({ copy: top, line: log.last });
    const states = await this.copyStates(repository, item, known);
    const moved: { place: string; files: Record<string, string>; written: string[] }[] = [];
    for (const [place, files] of states) {
      const before = item.states.get(place) ?? {}, written = Object.keys(files).filter(path => before[path] !== files[path]);
      if (written.length || Object.keys(before).some(path => !(path in files))) moved.push({ place, files, written });
    }
    if (!batch.logs.length && !moved.length) return null;
    if (log.commits.length || moved.some(({ written }) => written.length)) await this.writers.refresh();
    batch.commits = await this.foundCommits(repository, copy, log.commits, known);
    for (const { place, files, written } of moved) {
      let at: number | null = null, writer: { by: Writer; at: number } | null = null;
      const spans: { path: string; span: Span }[] = [];
      for (const path of written) {
        const stat = entryAt(join(top, path));
        const time = stat ? Math.min(now, Math.trunc(stat.ctimeMs)) : now, span = { from: stat ? time : now - 10_000, to: time };
        at = Math.max(at ?? 0, time);
        const by = this.writers.wrote(`${top}/${path}`, span);
        if (by && (!writer || time >= writer.at)) writer = { by, at: time };
        if (spans.length < 50) spans.push({ path: `${top}/${path}`, span });
      }
      const target = worktreeTarget(top, place);
      batch.states.push({ copy: top, place, target, title: this.titleOf(place), project: this.projectAt(repository.main), state: files,
        files: Object.keys(files).map(path => `${repository.main}/${path}`), at, writer: writer?.by ?? null });
      if (at !== null && !writer) this.lookUpLater({ kind: 'git', target, at, paths: spans, tries: 0 });
    }
    return { batch, settle: () => { this.logs.set(top, log.last); for (const { place, files } of moved) item.states.set(place, files); } };
  }

  private async foundCommits(repository: Repository, copy: WorkCopy, commits: readonly LoggedCommit[], places: readonly string[]): Promise<FoundCommit[]> {
    if (!commits.length) return [];
    const wanted = [...new Set(commits.map(({ sha }) => sha))];
    const here = [...(await knownCommits(copy.top, wanted)).values()], facts = await commitFacts(copy.top, here), remote = await remoteOf(copy.top);
    return commits.flatMap(({ sha, previous, at, amended, subject }): FoundCommit[] => {
      const fact = facts.get(sha);
      if (!fact) return [];
      const files = fact.files.slice(0, FILES_KEPT).map(path => `${repository.main}/${path}`);
      const touched = places.some(place => at + 1_000 > this.since.get(place)! && files.some(path => within(path, place)));
      if (!touched && !amended) return [];
      return [{ copy: copy.top, repository: repository.main, remote, sha, subject, at, files, patchId: fact.patchId, touched, project: this.projectAt(repository.main),
        writer: this.writers.committed(copy.top, sha, at),
        replaces: amended ? previous : null }];
    });
  }

  /** Finds the files of the commits and merged pull requests the history names, so a group can tell which are its own. */
  private async resolveReferences(): Promise<void> {
    const unresolved = this.options.unresolved();
    if (!unresolved.length || !this.repositories.size) return;
    const shas = unresolved.flatMap(({ sha }) => sha ?? []), waiting = unresolved.some(({ sha }) => sha === null);
    const since = Math.min(...unresolved.map(({ at }) => at)) - 86_400_000;
    const refs = new Map<string, GitRef>();
    for (const { main } of this.repositories.values()) {
      const held = await knownCommits(main, shas), merges = new Map((waiting ? await pullRequestMerges(main, since) : []).map(({ url, sha }) => [url, sha]));
      const found = unresolved.flatMap(({ ref, sha }) => { const known = sha === null ? merges.get(ref) : held.get(sha); return known ? [[ref, known] as const] : []; });
      if (!found.length) continue;
      const facts = await commitFacts(main, [...new Set(found.map(([, sha]) => sha))]), remote = await remoteOf(main);
      for (const [ref, sha] of found) {
        const fact = facts.get(sha);
        if (fact && !refs.has(ref)) refs.set(ref, { ref, repo: main, ...isCommitRef(ref) ? { remote, patchId: fact.patchId } : { mergeSha: sha },
          files: fact.files.slice(0, FILES_KEPT).map(path => `${main}/${path}`) });
      }
    }
    if (refs.size) await this.options.save({ ...emptyBatch(), refs: [...refs.values()] });
  }

  // -------------------------------------------------------------------------
  // Writers found late

  private lookUpLater(item: Omit<Unwritten, 'due'>): void {
    const wait = LOOK_UP_AGAIN[item.tries];
    if (wait === undefined || this.closed) return;
    this.unwritten.push({ ...item, due: Date.now() + wait });
    this.later(wait, () => this.lookUpWriters());
  }
  private later(wait: number, work: () => Promise<void>): void {
    const timer = setTimeout(() => { this.timers.delete(timer); void this.queue(work); }, wait);
    this.timers.add(timer);
  }
  private async lookUpWriters(): Promise<void> {
    const now = Date.now() + 50, items = this.unwritten.filter(({ due }) => due <= now);
    if (!items.length) return;
    this.unwritten = this.unwritten.filter(({ due }) => due > now);
    await this.writers.refresh();
    const batch = emptyBatch();
    for (const item of items) {
      const writer = item.paths.map(({ path, span }) => this.writers.wrote(path, span)).find(found => found !== null);
      if (writer) batch.named.push({ kind: item.kind, target: item.target, at: item.at, writer });
      else this.lookUpLater({ ...item, tries: item.tries + 1 });
    }
    if (batch.named.length) await this.options.save(batch);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const { timer } of this.waiting.values()) clearTimeout(timer);
    for (const timer of this.timers) clearTimeout(timer);
    for (const watch of this.fileRoots.values()) watch.close();
    for (const repository of this.repositories.values()) closeRepository(repository);
    await this.tail;
  }
}

function closeRepository(repository: Repository): void {
  repository.watches.forEach(watch => watch.close());
  for (const copy of repository.copies.values()) copy.watches.forEach(watch => watch.close());
}

function joined(batches: readonly ChangeBatch[]): ChangeBatch {
  const all = emptyBatch();
  for (const batch of batches) for (const key of Object.keys(all) as (keyof ChangeBatch)[]) (all[key] as unknown[]).push(...batch[key]);
  return all;
}
