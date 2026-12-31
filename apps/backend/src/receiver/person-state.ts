import { matchUiLocale, uiLocaleFromAcceptLanguage, uiLocaleOrDefault, type UiLocale } from '@alpacawork/core/ui-language';
import { serverText } from '@alpacawork/i18n/server';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { closeSync, fstatSync, readFileSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { PROBLEM_CODE, Problem, hasCode, originalTextIndex, platform, textExcerpt } from '@alpacawork/core';
import { defaultSettings, noticeStateSchema, withNoticeRead, type NoticeRead, readStoredSettings, personalSettings, readSettingValue, validSettingWrite,
  deleteSnippet, foldSnippet, markSnippets, matchSnippet, setSnippet, snippetListSchema, snippetSearchQuery,
  type PauseChoice, type SettingDefinition, type SettingValues, type Snippet, type SnippetChange,
  type SnippetMark, type SnippetProblem, type SnippetsResponse } from '@alpacawork/contract';
import type { SdkSettings } from '@alpacawork/contract/automation-program';
import { morningUntil, quietEnd } from '@alpacawork/contract';
import { serverZone } from '../analysis/calendar.js';
import { FileWriter } from '../raw/storage.js';
import { applyFirstRun, firstRunSchema, type FirstRunChange, type FirstRunResponse } from '@alpacawork/contract';

type Stored<T> = { version: 1; revision: string; value: T };
type PersonCache<T> = { checked?: { file: BigIntStats; stored: Stored<T> } };
const MAX_PERSON_BYTES = 1024 * 1024;

/** A rename publishes a complete file; readers need only the anchored descriptor. */
function readState<T>(writer: FileWriter, name: string, parse: (value: unknown) => T, cache?: PersonCache<T>): Stored<T> | null {
  let fd = -1;
  try {
    fd = platform.files.openReadOnly(join(writer.meta, name));
    const info = fstatSync(fd, { bigint: true });
    writer.regular(fd, info);
    if (info.size > MAX_PERSON_BYTES) throw new Error('Person state too large');
    // Check the opened file, including in-place repair, before reusing a validated revision.
    const checked = cache?.checked;
    if (checked && checked.file.dev === info.dev && checked.file.ino === info.ino &&
      checked.file.ctimeNs === info.ctimeNs && checked.file.mtimeNs === info.mtimeNs && checked.file.size === info.size)
      return checked.stored;
    const raw: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid person state');
    const stored = raw as Record<string, unknown>;
    if (stored.version !== 1 || typeof stored.revision !== 'string' || !stored.revision)
      throw new Error('Invalid person state envelope');
    const value: Stored<T> = { version: 1, revision: stored.revision, value: parse(stored.value) };
    if (cache) cache.checked = { file: info, stored: value };
    return value;
  } catch (error) {
    if (cache) delete cache.checked;
    if (hasCode(error, 'ENOENT')) return null;
    throw new Problem(PROBLEM_CODE.unavailable, `Cannot read ${name}; repair the file before editing`, undefined,
      { reason: { kind: 'cannot_read_repair_file_before_editing', name: String(name) }, cause: error });
  } finally { if (fd >= 0) closeSync(fd); }
}
function readPerson<T>(root: string, name: string, parse: (value: unknown) => T, cache?: PersonCache<T>): Stored<T> | null {
  const writer = new FileWriter(root);
  try { return readState(writer, name, parse, cache); }
  finally { writer.close(); }
}
/** Feed metadata observes a revision without creating a file or blocking the Task index on a damaged personal file. */
function personRevision<T>(root: string, name: string, parse: (value: unknown) => T, cache?: PersonCache<T>): string | null {
  try { return readPerson(root, name, parse, cache)?.revision ?? null; }
  catch { return null; }
}

/** Writes alone take the RAW lock and replace the file atomically. */
async function transaction<T>(root: string, name: string, parse: (value: unknown) => T,
  operation: (current: Stored<T> | null, put: (value: T) => Stored<T>) => Stored<T> | null | Promise<Stored<T> | null>) {
  const writer = new FileWriter(root);
  try {
    return await writer.locked(async () => {
      const current = readState(writer, name, parse);
      const put = (value: T): Stored<T> => {
        const next: Stored<T> = { version: 1, revision: randomUUID(), value: parse(value) };
        const bytes = JSON.stringify(next);
        if (Buffer.byteLength(bytes) > MAX_PERSON_BYTES)
          throw new Problem(PROBLEM_CODE.tooLarge, 'Person state too large', undefined, { reason: { kind: 'person_state_too_large' } });
        try {
          platform.files.writePrivate(join(writer.meta, name), bytes);
        } catch (error) {
          throw new Problem(PROBLEM_CODE.saveUnconfirmed, `Cannot confirm ${name}; reread before retrying`, undefined,
            { reason: { kind: 'cannot_confirm_reread_before_retrying', name: String(name) }, cause: error });
        }
        return next;
      };
      return operation(current, put);
    });
  } finally { writer.close(); }
}
/** One person's observations, apart from the conversation's Request/Run facts. No per-message count limit. */
const coordinatorReadStateSchema = z.object({
  conversationId: z.string().min(1).max(256),
  seen: z.array(z.string().min(1).max(256)).refine(ids => new Set(ids).size === ids.length, 'Duplicate seen ID'),
}).strict();
export function createCoordinatorReadState(root: string) {
  const name = 'coordinator-read.json';
  const parse = (value: unknown) => coordinatorReadStateSchema.parse(value);
  return {
    get: () => readPerson(root, name, parse),
    revision: () => personRevision(root, name, parse),
    change: (operation: (current: z.infer<typeof coordinatorReadStateSchema> | null, revision: string | null) => z.infer<typeof coordinatorReadStateSchema>) =>
      transaction(root, name, parse, (current, put) => {
        const value = operation(current?.value ?? null, current?.revision ?? null);
        return current && isDeepStrictEqual(current.value, value) ? current : put(value);
      }),
  };
}
/** The revision of settings no one has saved yet: a save may start from it while no file exists. */
export const UNSAVED_SETTINGS = 'unsaved';
export function createPersonSettings(root: string, definitions: readonly SettingDefinition[] = personalSettings) {
  // The file keeps the choices made; readers see them over the defaults.
  const parse = (value: unknown) => readStoredSettings(definitions, value);
  const view = (stored: SettingValues | undefined): SettingValues => ({ ...defaultSettings(definitions), timezone: serverZone(), ...stored });
  const result = (state: { value: SettingValues; revision: string }) => ({ values: view(state.value), revision: state.revision });
  /** Choices as they are saved, whichever way they came in. */
  const checked = (choices: Record<string, unknown>): SettingValues => Object.fromEntries(Object.entries(choices).map(([key, raw]) => {
    const value = readSettingValue(definitions, key, raw);
    if (!validSettingWrite(definitions, key, value))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Invalid setting or value', undefined, { reason: { kind: 'invalid_setting_or_value' } });
    return [key, value];
  }));
  /** Saves choices together; `expectedRevision` null changes them whatever else was saved since they were read. */
  const save = async (input: Record<string, unknown>, expectedRevision: string | null) => {
    const choices = checked(input);
    let previous: SettingValues | undefined;
    const state = await transaction(root, 'personal-settings.json', parse, (current, put) => {
      if (expectedRevision !== null && (current?.revision ?? UNSAVED_SETTINGS) !== expectedRevision)
        throw new Problem(PROBLEM_CODE.conflict, 'Settings changed in another view', undefined, { reason: { kind: 'settings_changed_another_view' } });
      const next: SettingValues = { ...current?.value, ...choices };
      // Quiet hours the person ended early start over when the hours themselves move.
      const before = view(current?.value);
      if ('push.quiet' in choices || 'push.quietFrom' in choices || 'push.quietTo' in choices ||
        ('timezone' in choices && choices.timezone !== before.timezone))
        next['push.quietResumedUntil'] = null;
      const stored = parse(next);
      // An explicit choice can match the effective default and still need to be persisted.
      if (!isDeepStrictEqual(before, view(stored))) previous = before;
      return isDeepStrictEqual(current?.value ?? {}, stored) ? current : put(stored);
    });
    return { previous, ...(state ? result(state) : { values: view(undefined), revision: UNSAVED_SETTINGS }) };
  };
  const changePause = async (duration: PauseChoice | null) => {
    const state = await transaction(root, 'personal-settings.json', parse, (current, put) => {
      const next: SettingValues = { ...current?.value };
      const now = Date.now(), seen = view(next);
      if (duration === null) {
        next['push.mutedUntil'] = null;
        const until = quietEnd(now, seen);
        next['push.quietResumedUntil'] = until ? new Date(until).toISOString() : null;
      } else {
        const until = duration === 'hour' ? now + 60 * 60_000 : duration === 'two-hours' ? now + 2 * 60 * 60_000
          : morningUntil(now, seen);
        next['push.mutedUntil'] = new Date(until).toISOString();
      }
      return put(next);
    });
    return result(state!);
  };
  return {
    revision: () => personRevision(root, 'personal-settings.json', parse),
    values: () => view(readPerson(root, 'personal-settings.json', parse)?.value),
    get: () => {
      const stored = readPerson(root, 'personal-settings.json', parse);
      return stored ? result(stored) : { values: view(undefined), revision: UNSAVED_SETTINGS };
    },
    /** The first screen navigation selects a language unless the person already chose one. */
    initializeLanguage: async (acceptLanguage: string) => {
      const language = uiLocaleFromAcceptLanguage(acceptLanguage);
      if (!language || 'language' in (readPerson(root, 'personal-settings.json', parse)?.value ?? {})) return null;
      const state = await transaction(root, 'personal-settings.json', parse, (current, put) =>
        current && 'language' in current.value ? current : put({ ...current?.value, language }));
      return state!.revision;
    },
    save,
    /** The values as a save of these choices would leave them. */
    preview: (choices: Record<string, unknown>) =>
      ({ ...view(readPerson(root, 'personal-settings.json', parse)?.value), ...checked(choices) }),
    pause: (duration: PauseChoice) => changePause(duration),
    resume: () => changePause(null),
  };
}
/**
 * The workspace's time zone at this moment: the one chosen, or the server computer's. Settings that cannot be read throw,
 * since work done in a guessed zone would run at the wrong time.
 */
export function savedTimeZone(root: string): string {
  return String(createPersonSettings(root).values().timezone);
}
/** The time zone agents are told times in: as `savedTimeZone`, but settings that cannot be read stop no message or answer. */
export const agentTimeZone = (root: string): string => String(savedPersonSettings(root)?.timezone ?? serverZone());
/** The settings the SDK reads and changes, as its contract names them. */
export const sdkSettings = (values: SettingValues): SdkSettings =>
  ({ timezone: String(values.timezone), language: uiLocaleOrDefault(values.language) });
/**
 * The theme saved for the screen when it is light or dark, else null (following the OS). Settings that cannot be read
 * name none: the page still opens and shows that failure itself.
 */
export function savedTheme(root: string): 'light' | 'dark' | null {
  try {
    const value = createPersonSettings(root).values().theme;
    return value === 'light' || value === 'dark' ? value : null;
  } catch (error) {
    if (error instanceof Problem && error.code === PROBLEM_CODE.unavailable) return null;
    throw error;
  }
}
/**
 * The UI language saved for the screen, or null when settings cannot be read (the page still opens and falls back
 * to the browser hint). On a first visit, navigation runs `initializeLanguage` before serving `index.html`.
 */
export function savedLanguage(root: string): UiLocale | null {
  const settings = savedPersonSettings(root);
  return settings ? uiLocaleOrDefault(settings.language) : null;
}
function savedPersonSettings(root: string): SettingValues | null {
  try {
    return createPersonSettings(root).values();
  } catch (error) {
    if (error instanceof Problem && error.code === PROBLEM_CODE.unavailable) return null;
    throw error;
  }
}

/** The reply language for AI conversations (`ai.language`), if saved and readable. */
export function savedReplyLanguage(root: string): string | null {
  const value = savedPersonSettings(root)?.['ai.language'];
  return typeof value === 'string' ? value : null;
}

/** Generated History titles follow the reply language when a matching catalog exists. */
export function savedHistoryLocale(root: string): UiLocale {
  const settings = savedPersonSettings(root);
  const reply = settings?.['ai.language'];
  return (typeof reply === 'string' ? matchUiLocale([reply]) : undefined) ?? uiLocaleOrDefault(settings?.language);
}

const SNIPPETS_FILE = 'snippets.json';
/** The person's snippets and revision, shared by the screen and commands. */
export function createSnippets(root: string) {
  const parse = (value: unknown) => snippetListSchema.parse(value);
  const revisions: PersonCache<Snippet[]> = {};
  const result = (stored: Stored<Snippet[]> | null): SnippetsResponse =>
    ({ snippets: stored?.value ?? [], revision: stored?.revision ?? UNSAVED_SETTINGS });
  const read = () => result(readPerson(root, SNIPPETS_FILE, parse));
  const rejected = (reason: SnippetProblem) => new Problem(PROBLEM_CODE.invalidInput, `Snippet: ${reason.kind}`, undefined, { reason });
  /** A change made on the list as it is; one written against a list read earlier (`expectedRevision`) is refused once it moved. */
  const change = async (expectedRevision: string | null, next: (list: Snippet[]) => Snippet[] | SnippetProblem) =>
    result(await transaction(root, SNIPPETS_FILE, parse, (current, put) => {
      if (expectedRevision !== null && (current?.revision ?? UNSAVED_SETTINGS) !== expectedRevision)
        throw new Problem(PROBLEM_CODE.conflict, 'Snippets changed elsewhere', undefined, { reason: { kind: 'snippets_changed' } });
      const list = next(current?.value ?? []);
      if (!Array.isArray(list)) throw rejected(list);
      return isDeepStrictEqual(current?.value ?? [], list) ? current : put(list);
    }));
  return {
    revision: () => personRevision(root, SNIPPETS_FILE, parse, revisions),
    list: (text = '') => {
      const { snippets, revision } = read();
      const query = snippetSearchQuery(text);
      return { snippets: snippets.flatMap(each => {
        const match = matchSnippet(each, query);
        if (!match) return [];
        const { id, key, category, auto } = each;
        const index = match.index === 0 ? 0 : originalTextIndex(match.line, match.index, foldSnippet);
        return [{ id, key, category, ...auto && { auto }, excerpt: textExcerpt(match.line, index) }];
      }), revision };
    },
    get: (id?: string): SnippetsResponse => {
      const current = read();
      if (id === undefined) return current;
      const snippet = current.snippets.find(each => each.id === id);
      if (!snippet) throw rejected({ kind: 'snippet_not_found' });
      return { snippets: [snippet], revision: current.revision };
    },
    /** `added`: how a new snippet came: `unseen` new to the person until a list shows it, `auto` an AI's own judgment. */
    set: (input: SnippetChange, expectedRevision: string, added: { unseen: boolean; auto: boolean }) =>
      change(expectedRevision, list => setSnippet(list, input, { id: randomUUID(), addedAt: new Date().toISOString(), ...added })),
    /** Counted and seen as they happen, so no earlier read is compared. */
    mark: (input: SnippetMark) => change(null, list => markSnippets(list, input)),
    delete: (id: string, expectedRevision: string) => change(expectedRevision, list => deleteSnippet(list, id)),
  };
}
/** The file a new workspace's initialization writes. */
export const FIRST_RUN_FILE = 'first-run.json';
/**
 * The setup of a new workspace (`state: null` for a workspace without one), and which project is the practice one. A
 * workspace without a setup is never given one: only the practice project made there is written, as of a finished setup.
 */
export function createFirstRunState(root: string, beforeFinish: () => void) {
  const parse = (value: unknown) => firstRunSchema.parse(value);
  return {
    get: (): FirstRunResponse => ({ state: readPerson(root, FIRST_RUN_FILE, parse)?.value ?? null }),
    /** For the index: null also where the file cannot be read, which the setup screen says. */
    practice: (): string | null => {
      try { return readPerson(root, FIRST_RUN_FILE, parse)?.value.project ?? null; }
      catch { return null; }
    },
    change: async (change: FirstRunChange): Promise<FirstRunResponse> => {
      const stored = await transaction(root, FIRST_RUN_FILE, parse, (current, put) => {
        const next = applyFirstRun(current?.value ?? null, change, new Date().toISOString());
        if (!next) return null;
        if (current && !current.value.finishedAt && next.finishedAt) beforeFinish();
        return current && isDeepStrictEqual(current.value, next) ? current : put(next);
      });
      return { state: stored?.value ?? null };
    },
  };
}
/**
 * The one sentence on language that every AI conversation alpacawork launches is given: the coordinator on the screen,
 * and each owner's and member's Run. It is written plainly so that the user, the policy or another instruction
 * the agent follows can name a language for a particular output (a PR in English, a translation); which instruction
 * wins a conflict is the skill's ("Policy" in SKILL.md), not this sentence's.
 * Where the screen has text in that language, the sentence also gives the names it uses for the roles, so that what
 * an agent writes says them the same way.
 */
export const languageLine = (tag: string) =>
  `Language: ${tag} (${new Intl.DisplayNames('en', { type: 'language' }).of(new Intl.Locale(tag).language)}). ` +
  'Write your replies, progress updates included, and what you write in alpacawork (titles, values, requests, reports, ' +
  'questions, records) in this language, ' +
  'even when what you receive is written in another. ' +
  'Where the user, the policy or other instructions you follow name a language for a particular output, ' +
  'or the work itself needs another language, follow that.' +
  roleNames(tag) + '\n';
function roleNames(tag: string): string {
  const locale = matchUiLocale([tag]);
  if (!locale) return '';
  const t = serverText(locale);
  return ` The screen calls the coordinator "${t('server:hostAlert.coordinator')}", an owner "${t('server:roleName.owner')}", ` +
    `a member "${t('server:roleName.member')}" and an agent of any role "${t('server:roleName.agent')}": when you write in this language, use these names for them.`;
}
export function createNoticeState(root: string) {
  const name = 'notice-state.json';
  const parse = (value: unknown) => noticeStateSchema.parse(value);
  type NoticeState = ReturnType<typeof parse>;
  const cache: PersonCache<NoticeState> = {};
  const read = () => readPerson(root, name, parse, cache);
  const revisions = new WeakMap<Stored<NoticeState>, string>();
  // A compact receipt certifies the caller's exact base. Hand edits can change its contents while keeping the saved UUID.
  const revisionOf = (snapshot: Stored<NoticeState> | null) => {
    if (!snapshot) return null;
    let revision = revisions.get(snapshot);
    if (!revision) {
      revision = createHash('sha256').update(JSON.stringify(snapshot)).digest('base64url');
      revisions.set(snapshot, revision);
    }
    return revision;
  };
  const save = async (expectedRevision: string | null, change: (state: NoticeState | null) => NoticeState) => {
    const next = await transaction(root, name, parse, (current, put) => {
      if (revisionOf(current) !== expectedRevision)
        throw new Problem(PROBLEM_CODE.conflict, 'Notice state changed in another view', undefined, { reason: { kind: 'notice_state_changed_another_view' } });
      const state = change(current?.value ?? null);
      return current && isDeepStrictEqual(current.value, state) ? current : put(state);
    });
    return { state: next!.value, revision: revisionOf(next)! };
  };
  return {
    revision: () => {
      try { return revisionOf(read()); }
      catch { return null; }
    },
    get: async () => {
      const current = read();
      return { state: current?.value ?? null, revision: revisionOf(current) };
    },
    save: (state: NoticeState, expectedRevision: string | null) => save(expectedRevision, () => state),
    markRead: async (read: NoticeRead, expectedRevision: string) => {
      // The revision check requires an existing state for this non-null revision.
      const { revision } = await save(expectedRevision, state => withNoticeRead(state!, read));
      return { revision };
    },
  };
}
