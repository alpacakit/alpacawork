import { commandRoute } from '@alpacawork/contract/command-path';
import { readQuery, readIndex, readAcquisition, subscribeReads, captureReadBoundary, sameReadSession } from './read-model';
import { readWriteBasis } from './connection';
import { useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { activateLocale, i18n } from '@alpacawork/i18n';
import { isUiLocale } from '@alpacawork/core/ui-language';
import { personalSettings, personalSettingsResponseSchema, type SettingDefinition, type SettingValues } from '@alpacawork/contract';
import { createApi, retryOf } from './client';
import { onlineManager } from '@tanstack/react-query';
import { queryClient } from './query-client';
import { resources, fetchAcceptedResource, acceptPersonalRead, captureResourceRead, admitResourceRead, confirmPersonalRead, readState, sameReadScope, liveRead } from './resources';
import { canSendWrites, feedOutOfReach, useConnection } from './connection';
import { notify, recordFailure } from '@/lib/notify';
import { useReloadHolds } from '@/features/update/reload-holds';
import { confirmWriteIntent, conflictWriteIntent, intentKey, intentKeyParts, isLiveWrite, resetWriteIntent, submitWriteIntent, useWriteIntentStore } from './write-intent';

const api = createApi();
async function readSettings(root: string, force = false) {
  const options = resources.personalSettings(root);
  if (force) await queryClient.invalidateQueries({ queryKey: options.queryKey, exact: true, refetchType: 'none' });
  return fetchAcceptedResource(queryClient, options);
}
type Status = 'idle' | 'loading' | 'ready' | 'error';
/** A choice whose save has not ended. `from` is the saved value it was made against; `mark` tells it from a later one. */
type Choice = { value: string | boolean | null; from: SettingValues[string] | undefined; mark: symbol };
type PersonState = {
  root: string | null;
  status: Status;
  values: SettingValues;
  revision: string;
  fresh: boolean;
  /**
   * The values the theme and language are drawn from; null while the page stays as the server started it. A copy restored
   * from this device may be older than that, so it draws them only once current with what the server sent this page, or
   * with the server out of reach, when the copy is all there is.
   */
  appearance: SettingValues | null;
  loadError?: unknown;
  /** Each setting's latest choice not saved yet, waiting its turn or on its way: shown in place of the saved value. */
  choices: Readonly<Partial<Record<string, Choice>>>;
  load: (root: string, force?: boolean) => Promise<void>;
  save: (key: string, value: string | boolean | null) => Promise<boolean>;
};
function applyLanguage(values: SettingValues) {
  if (i18n.isInitialized && i18n.language !== values.language && isUiLocale(values.language)) activateLocale(values.language);
}
type PersonControl = Omit<PersonState, 'values' | 'revision' | 'fresh' | 'appearance'>;
const definitions: readonly SettingDefinition[] = personalSettings;
const noticeSlot = (key: string) => `personal-setting:${key}`;
/** Says by the setting's name that a choice of it is not saved, in the setting's one slot, whoever found that out. */
export function notifyUnsaved(key: string, issue: 'conflict' | 'error' | 'unsent') {
  const label = definitions.find(item => item.key === key)?.labelKey;
  notify.error(i18n.t(`panels:settings.personal.issue.${issue}`), { id: noticeSlot(key), kept: true, detail: label && i18n.t(label, { ns: 'panels' }) });
}
/** The last save asked for. Every setting is saved against one revision, so they go one at a time, in the order chosen. */
let last: Promise<unknown> | undefined;
/** How long a save that waited for an earlier one waits for the settings to be read again before it is refused. */
const SETTLE_MS = 10_000;
/**
 * Runs `save` after the saves asked for before it. A choice belongs to the read session it was made in (the workspace
 * and read scope then shown): `done` is called as soon as that session is left (seen at any index change), and when
 * the save ends. One that waited is sent only in that same session: a restore, a root change or a cleared and recreated
 * read since refuses it, so an old screen's choice never becomes a new write in another scope.
 */
function inTurn(save: () => Promise<boolean>, done: () => void): Promise<boolean> {
  const boundary = captureReadBoundary(queryClient);
  let left = false;
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (left || event.query.queryKey[0] !== 'index' || sameReadSession(queryClient, boundary)) return;
    left = true;
    done();
  });
  const earlier = last;
  const run = earlier
    ? earlier.then(settled, settled).then(() => left || !sameReadSession(queryClient, boundary) ? false : save())
    : save();
  last = run;
  // A reload would drop the choices still waiting.
  useReloadHolds.getState().hold('personal-settings', true);
  void run.finally(() => {
    stop();
    done();
    if (last !== run) return;
    last = undefined;
    useReloadHolds.getState().hold('personal-settings', false);
  }).catch(() => undefined);
  return run;
}
/** After an earlier save: until the settings are read again and may be written (refused by the save itself otherwise). */
function settled() {
  const ready = () => { const state = personalSnapshot(); return state.status === 'ready' && state.fresh; };
  if (ready()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const stop = subscribePersonal(() => { if (ready()) { stop(); clearTimeout(timer); resolve(); } });
    const timer = setTimeout(() => { stop(); resolve(); }, SETTLE_MS);
  });
}
const controls = createStore<PersonControl>((set) => {
  const get = () => personalSnapshot();
  return {
  root: null, status: 'idle', choices: {},
  load: async (root, force = false) => {
    if (get().root !== root) set({ root, status: 'loading', loadError: undefined });
    else if (get().status !== 'ready') set({ status: 'loading' });
    const source = readIndex(queryClient);
    try {
      await readSettings(root, force);
      const current = get();
      if (current.root !== root || current.status !== 'ready') return;
      // The GET has already published through the common read owner. Apply only
      // that current projection: its own revision change is not a competing save.
      for (const [key, entry] of Object.entries(useWriteIntentStore.getState().entries)) {
        const { root: entryRoot, operation } = intentKeyParts(key);
        if (entryRoot !== root || !operation.startsWith('personal-setting:') || entry.status !== 'unconfirmed') continue;
        const field = operation.slice('personal-setting:'.length);
        const payload = entry.payload as { value: string | boolean; expectedRevision: string };
        if (current.values[field] === payload.value) confirmWriteIntent(key);
        else if (current.revision !== payload.expectedRevision && conflictWriteIntent(key)) notifyUnsaved(field, 'conflict');
      }
      set({ status: 'ready', loadError: undefined });
    } catch (error) {
      if (get().root === root && (!source || sameReadScope(queryClient, source))) set({ status: 'error', loadError: error });
    }
  },
  // Saves run one after another, whichever settings they are: a later choice waits for the earlier ones to end,
  // rereads and resends included, and for the settings to be read again, then is compared and sent. A choice that ends
  // unsaved is said once.
  save: (key, value) => {
    const noticeId = noticeSlot(key);
    notify.dismiss(noticeId);
    const waiting = controls.getState().choices[key];
    const mark = Symbol(key);
    const choose = (choice: Choice | undefined) => set(({ choices }) => ({ choices: { ...choices, [key]: choice } }));
    const latestChoice = () => controls.getState().choices[key];
    // Made over a choice not saved yet, it was made against what that one was.
    choose({ value, from: waiting ? waiting.from : get().values[key], mark });
    const unsaved = (issue: 'conflict' | 'error' | 'unsent') => {
      if (latestChoice()?.mark === mark) notifyUnsaved(key, issue);
      return false;
    };
    /** Now saved: a later choice of this setting, made while this one was on its way, goes on from this value. */
    const saved = () => {
      const later = latestChoice();
      if (later && later.mark !== mark) choose({ ...later, from: value });
      return true;
    };
    return inTurn(async () => {
      const choice = latestChoice();
      // A later choice of this setting replaced this one while it waited: that one is sent instead.
      if (choice?.mark !== mark) return true;
      const initial = get();
      const held = initial.root ? useWriteIntentStore.getState().entries[intentKey(initial.root, noticeId, null)] : undefined;
      // An earlier save still to be checked: its check saves only what it sent, so a different choice is not saved.
      if (held?.status === 'unconfirmed') return (held.payload as { value: unknown }).value === value ? false : unsaved('unsent');
      if (!initial.root || initial.status !== 'ready' || !initial.fresh) return unsaved('error');
      const root = initial.root;
      const source = readIndex(queryClient);
      const writeKey = intentKey(root, noticeId, null);
      if (isLiveWrite(held?.status)) return unsaved('error');
      const previous = initial.values[key];
      if (previous === value) return true;
      // Changed elsewhere since it was chosen: what was saved there is not replaced unseen.
      if (previous !== choice.from) return unsaved('conflict');
      const accept = (next: { values: SettingValues; revision: string }, observedRevision: string, started: ReturnType<typeof captureResourceRead>) => {
        const current = get();
        if (current.root !== root || source && !sameReadScope(queryClient, source)) return null;
        if (!admitResourceRead(queryClient, started)) return null;
        // Revisions are opaque. A response started from an older local revision
        // cannot replace a snapshot that another in-flight save has since accepted.
        if (current.revision !== observedRevision) return { values: current.values, revision: current.revision };
        if (!acceptPersonalRead(queryClient, resources.personalSettings(root).queryKey, next, started)) return null;
        return next;
      };
      /** The saved values as read now, once this save's scope still admits them; null when it no longer does. */
      const rereadAccepted = async () => {
        const observedRevision = get().revision;
        const started = captureResourceRead(queryClient, resources.personalSettings(root).queryKey);
        const fetched = await readSettings(root, true);
        confirmPersonalRead(queryClient, resources.personalSettings(root).queryKey, fetched);
        return accept(fetched, observedRevision, started);
      };
      let expectedRevision = initial.revision;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const started = captureResourceRead(queryClient, resources.personalSettings(root).queryKey);
            const delivery = submitWriteIntent(writeKey, () => ({ key, value, expectedRevision }), input =>
              api.request(commandRoute('settings/set'), personalSettingsResponseSchema, undefined, input, undefined, readWriteBasis(resources.personalSettings(root).queryKey, expectedRevision)), undefined, undefined, { path: 'settings/set', response: 'personal', label: key });
            if (!delivery) return unsaved('error');
            const next = await delivery;
            const accepted = accept(next, expectedRevision, started);
            if (!accepted) return false;
            return accepted.values[key] === value && saved();
          } catch (error) {
            if (retryOf(error) === 'reread') {
              recordFailure(error, `personal setting ${key}`);
              let latest;
              try { latest = await rereadAccepted(); }
              catch (readError) {
                recordFailure(readError, `personal setting ${key}`);
                return unsaved('conflict');
              }
              if (!latest) return false;
              if (latest.values[key] === value) {
                resetWriteIntent(writeKey);
                return saved();
              }
              if (latest.values[key] !== previous) return unsaved('conflict');
              if (attempt === 1) {
                resetWriteIntent(writeKey);
                return unsaved('error');
              }
              expectedRevision = latest.revision;
              continue;
            }
            throw error;
          }
        }
      } catch (error) {
        const unconfirmed = retryOf(error) === 'check';
        recordFailure(error, `personal setting ${key}`);
        if (!unconfirmed) return unsaved('error');
        try {
          const latest = await rereadAccepted();
          if (!latest) return false;
          if (latest.values[key] === value) {
            confirmWriteIntent(writeKey);
            return saved();
          }
          if (latest.values[key] !== previous) {
            conflictWriteIntent(writeKey);
            return unsaved('conflict');
          }
        } catch { /* The recovery notice still offers to check the original write. */ }
        return false;
      }
      return false;
    }, () => { if (latestChoice()?.mark === mark) choose(undefined); });
  },
};
});
// A view is derived from the shared Query at notification time. Controls never own a second settings payload.
let previous: { control: PersonControl; queryState: unknown; indexState: unknown; connection: unknown; view: PersonState } | undefined;
function personalSnapshot(): PersonState {
  const control = controls.getState();
  const query = readQuery(queryClient, resources.personalSettings(readIndex(queryClient)?.root ?? control.root ?? '').queryKey);
  const indexState = queryClient.getQueryState(['index']);
  const connection = useConnection.getState();
  if (previous?.control === control && previous.queryState === query?.state && previous.indexState === indexState && previous.connection === connection) return previous.view;
  const read = readState<{ values: SettingValues; revision: string }>(queryClient, query?.queryKey ?? resources.personalSettings(control.root ?? '').queryKey);
  const data = read.data, root = readIndex(queryClient)?.root ?? control.root, values = data?.values ?? EMPTY_VALUES;
  const older = !!query && readAcquisition(query)?.source === 'checkpoint' && !(read.assessment.project && liveRead(queryClient))
    && !feedOutOfReach(connection, onlineManager.isOnline());
  const appearance = data && !older ? values : previous && previous.view.root === root ? previous.view.appearance : null;
  const view: PersonState = { ...control, root, values, revision: data?.revision ?? '', appearance,
    status: read.status === 'idle' && control.status !== 'ready' ? control.status : read.status, fresh: read.assessment.project && canSendWrites(),
    loadError: query ? query.state.error ?? undefined : control.loadError };
  // Equal fields keep the drawn view: an index publication that changes nothing here redraws nothing.
  const kept = previous && sameFields(previous.view, view) ? previous.view : view;
  previous = { control, queryState: query?.state, indexState, connection, view: kept };
  return kept;
}
const EMPTY_VALUES: SettingValues = {};
const sameFields = (a: object, b: object) => { const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x); return keys.length === Object.keys(y).length && keys.every(key => Object.is(x[key], y[key])); };
const subscribePersonal = (changed: () => void) => {
  const one = controls.subscribe(changed), two = subscribeReads(queryClient, changed), three = useConnection.subscribe(changed);
  return () => { one(); two(); three(); };
};
export function usePersonalSettings<T = PersonState>(selector: (state: PersonState) => T = state => state as unknown as T): T {
  return useSyncExternalStore(subscribePersonal, () => selector(personalSnapshot()));
}
usePersonalSettings.getState = personalSnapshot;
/** Hears every change of the view `getState` derives (its reads, their proofs, the connection), as the hook does. */
usePersonalSettings.subscribe = subscribePersonal;
usePersonalSettings.setState = controls.setState;
usePersonalSettings.getInitialState = controls.getInitialState;

/**
 * What a setting's control shows: the value picked, from the press until the read shows what the save left. A choice not
 * saved yet comes first, as one still waiting its turn has no send record. A save can be answered before the read that
 * carries it arrives, and the old value must not come back in between. Each save makes a new revision, so a read still
 * at the revision the save started from is older than it.
 */
export const visibleSettingValue = (key: string, state: PersonState) => {
  const choice = state.choices[key];
  if (choice) return choice.value;
  const entry = state.root ? useWriteIntentStore.getState().entries[intentKey(state.root, `personal-setting:${key}`, null)] : undefined;
  const sent = entry?.payload as { value: string | boolean; expectedRevision: string } | undefined;
  const ahead = entry?.status === 'pending' || entry?.status === 'confirmed' && sent?.expectedRevision === state.revision;
  return ahead ? sent!.value : state.values[key];
};

// Proof reception and index publication also notify through setState. Apply the
// language synchronously after either, rather than only a Query success.
const drawLanguage = () => {
  // Setup already shows the chosen language. An earlier save must not switch it back while it waits.
  const { appearance, choices } = personalSnapshot();
  if (appearance && !choices.language) applyLanguage(appearance);
};
queryClient.getQueryCache().subscribe(event => {
  if (event.type !== 'updated' || !['person-settings', 'index'].includes(String(event.query.queryKey[0]))) return;
  drawLanguage();
});
useConnection.subscribe(drawLanguage);
controls.subscribe((state, before) => {
  if (before.choices.language && !state.choices.language) drawLanguage();
});
