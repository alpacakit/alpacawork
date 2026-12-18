import type { ServerSettings } from '@alpacawork/contract';
import { ApiError } from '@/data/client';
import type { WriteBasis } from '@/data/connection';
import { applyModelRootSettings, useSaveModelRoots, useSaveServerSettings, type RootSettingsEdit, type RootSettingsResult } from '@/data/queries';
import { intentKey, useWriteIntent } from '@/data/write-intent';
import { settingsWrites } from './settings-writes';

export type ConfigSettingsEdit = { yaml: string; agents: string; expected: string };
type SettingsEdit = ConfigSettingsEdit | RootSettingsEdit;
type SettingsResult = ServerSettings | RootSettingsResult;
type Part = 'config' | 'roots';

export function useServerSettingsWrites(root: string, surface: 'setup' | 'server-settings') {
  const config = useSaveServerSettings({ errorToast: false });
  const roots = useSaveModelRoots();
  const configIntent = useWriteIntent<SettingsEdit, SettingsResult>(intentKey(root, surface, null), input => {
    const { expected, yaml, agents } = input as ConfigSettingsEdit;
    return { path: 'config/set', response: 'settings', body: { expectedConfigHash: expected, config: yaml, agents } };
  });
  const rootsIntent = useWriteIntent<SettingsEdit, SettingsResult>(intentKey(root, surface + '-model-rules', null), input => ({
    path: 'model/rules/set', response: 'modelRules', body: input,
  }));
  const send = (input: SettingsEdit, opId: string, basis?: WriteBasis) => 'changes' in input
    ? roots.mutateAsync({ edit: input, opId, basis })
    : config.mutateAsync({ ...input, opId, basis });
  const writes = settingsWrites([configIntent, rootsIntent], send);
  return {
    ...writes,
    async save(baseline: ServerSettings, edits: { config?: ConfigSettingsEdit; roots?: RootSettingsEdit }) {
      let settings = baseline;
      const saved: Part[] = [];
      const failed: { part: Part; error: unknown }[] = [];
      for (const [part, intent] of [['config', configIntent], ['roots', rootsIntent]] as const) {
        const edit = edits[part];
        if (!edit) continue;
        try {
          const pending = intent.submit(() => edit, send);
          if (!pending) throw new ApiError('The saved operation must be checked before sending', 'unavailable', 'check');
          const result = await pending;
          settings = 'rows' in result ? applyModelRootSettings(settings, result) : result;
          saved.push(part);
        } catch (error) {
          failed.push({ part, error });
          // The second write validates against the installed agents. Wait for an uncertain config write to settle.
          if (error instanceof ApiError && error.retry === 'check') break;
        }
      }
      return { settings, saved, failed };
    },
  };
}
