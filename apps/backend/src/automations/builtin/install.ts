import { Problem } from '@alpacawork/core';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { defaultAiStack } from '../../ai-stack.js';
import { readAgentsSettings } from '../../agents-settings.js';
import { savedHistoryLocale, savedReplyLanguage } from '../../receiver/person-state.js';
import { bundleLifecycle, bundleVersion, checkBuiltinAi, createBundleAutomation, readBuiltinAutomation,
  prepareAutomationVersion, saveBundleAutomation } from '../bundle-store.js';
import { instructionLessons } from './instruction-lessons/source.js';

const key = 'instruction-lessons';
const system = { kind: 'system' } as const;

function prepare(root: string, now: Date) {
  const settings = readAgentsSettings(root);
  const worker = settings.ok ? defaultAiStack(settings.config)[0] : undefined;
  const reply = savedReplyLanguage(root);
  const locale = (reply ? matchUiLocale([reply]) : savedHistoryLocale(root)) === 'ja' ? 'ja' : 'en';
  const source = instructionLessons(locale, worker ? {
    agent: worker.agent, model: worker.values.model ?? null, effort: worker.values.effort ?? null,
  } : null);
  const bundle = prepareAutomationVersion(root, source.files, now, false);
  let ready = false;
  try {
    checkBuiltinAi(root, bundle.config);
    ready = true;
  } catch (error) {
    if (!(error instanceof Problem && error.reason?.kind === 'automation_builtin_ai_unavailable')) throw error;
  }
  return { name: source.name, bundle, ready, settingsReadable: settings.ok };
}

/** Prepare once, then install in independent writes so a faulty project cannot undo the others. */
export function installBuiltins(root: string, projects?: readonly string[], now = new Date()) {
  try {
    const control = new ControlStore(root);
    try {
      const db = control.connection;
      const active = db.prepare("SELECT external_id FROM tasks WHERE kind='project' AND lifecycle='active' AND (? IS NULL OR external_id IN (SELECT value FROM json_each(?))) ORDER BY created_at,id");
      const selection = projects === undefined ? null : JSON.stringify(projects);
      const targets = active.all(selection, selection);
      if (!targets.length) return;
      const { name, bundle, ready, settingsReadable } = prepare(root, now);
      const at = now.toISOString();
      for (const row of targets) {
        const project = String(row.external_id);
        try {
          control.write(() => {
            const current = readBuiltinAutomation(db, project, key);
            // Restoring a system version opts back into updates.
            if (current && (!settingsReadable || current.latest === bundle.digest ||
              bundleVersion(db, current.uuid, current.latest).savedBy.kind !== 'system')) return;
            const { automation } = current ? saveBundleAutomation(db, current, bundle, system, at)
              : createBundleAutomation(db, project, name, bundle, system, at, undefined, key);
            if (current && !current.enabled) return;
            bundleLifecycle(db, root, automation, ready
              ? { kind: 'enabled', acknowledge: false, checkedBuiltinDigest: bundle.digest }
              : { kind: 'disabled', reason: 'ai_unavailable' }, system, now);
          });
        } catch (error) { console.error('Could not install the built-in automation in project', project, error); }
      }
    } finally { control.close(); }
  } catch (error) { console.error('Could not prepare built-in automation installation', error); }
}
