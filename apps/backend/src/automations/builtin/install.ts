import { Problem } from '@alpacawork/core';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { defaultAiStack } from '../../ai-stack.js';
import { readAgentsSettings } from '../../agents-settings.js';
import { savedHistoryLocale, savedReplyLanguage } from '../../receiver/person-state.js';
import { automationBundleDigest, bundleLifecycle, createBundleAutomation, readBuiltinAutomation,
  prepareAutomationVersion, saveBundleAutomation } from '../bundle-store.js';
import { instructionLessons } from './instruction-lessons/source.js';

const key = 'instruction-lessons';
const system = { kind: 'system' } as const;

function builtinSource(root: string) {
  const settings = readAgentsSettings(root);
  const worker = settings.ok ? defaultAiStack(settings.config)[0] : undefined;
  const reply = savedReplyLanguage(root);
  const locale = (reply ? matchUiLocale([reply]) : savedHistoryLocale(root)) === 'ja' ? 'ja' : 'en';
  const source = instructionLessons(locale, worker ? {
    agent: worker.agent, model: worker.values.model ?? null, effort: worker.values.effort ?? null,
  } : null);
  return { ...source, settingsReadable: settings.ok };
}

/** Prepare once, then install in independent writes so a faulty project cannot undo the others. */
export function installBuiltins(root: string, projects?: readonly string[], now = new Date()) {
  try {
    const control = new ControlStore(root);
    try {
      const db = control.connection;
      const active = db.prepare("SELECT external_id FROM tasks WHERE kind='project' AND lifecycle='active' AND (? IS NULL OR external_id IN (SELECT value FROM json_each(?))) ORDER BY created_at,id");
      const selection = projects === undefined ? null : JSON.stringify(projects);
      const targets = active.all(selection, selection).map(row => String(row.external_id));
      if (!targets.length) return;
      const { name, files, settingsReadable } = builtinSource(root);
      const digest = automationBundleDigest(files);
      // Restoring a system version opts back into updates.
      const needsInstall = (current: ReturnType<typeof readBuiltinAutomation>) =>
        !current || settingsReadable && current.systemVersion && (current.latest !== digest || current.name !== name);
      const pending = targets.filter(project => needsInstall(readBuiltinAutomation(db, project, key)));
      if (!pending.length) return;
      const bundle = prepareAutomationVersion(root, files, now, false);
      const at = now.toISOString();
      for (const project of pending) {
        try {
          control.write(() => {
            const current = readBuiltinAutomation(db, project, key);
            if (!needsInstall(current)) return;
            const { automation } = current ? saveBundleAutomation(db, current, bundle, system, at, undefined, name)
              : createBundleAutomation(db, project, name, bundle, system, at, undefined, key);
            if (current && !current.enabled) return;
            try {
              bundleLifecycle(db, root, automation, { kind: 'enabled', acknowledge: false }, system, now);
            } catch (error) {
              if (!(error instanceof Problem && error.reason?.kind === 'automation_builtin_ai_unavailable')) throw error;
              bundleLifecycle(db, root, automation, { kind: 'disabled', reason: 'ai_unavailable' }, system, now);
            }
          });
        } catch (error) { console.error('Could not install the built-in automation in project', project, error); }
      }
    } finally { control.close(); }
  } catch (error) { console.error('Could not prepare built-in automation installation', error); }
}
