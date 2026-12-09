import type { DatabaseSync } from 'node:sqlite';
import { Problem } from '@alpacawork/core';
import { matchUiLocale } from '@alpacawork/core/ui-language';
import { defaultAiStack } from '../../ai-stack.js';
import { readAgentsSettings } from '../../agents-settings.js';
import { savedHistoryLocale, savedReplyLanguage } from '../../receiver/person-state.js';
import { automationBundleDigest, bundleLifecycle, bundleVersion, createBundleAutomation, listBundleAutomations,
  prepareAutomationVersion, saveBundleAutomation } from '../bundle-store.js';
import { instructionLessons } from './instruction-lessons/source.js';

const key = 'instruction-lessons';
const system = { kind: 'system' } as const;

/** Install bundled programs at production startup and when a project is created. */
export function installBuiltins(db: DatabaseSync, root: string, now = new Date()) {
  const projects = db.prepare("SELECT external_id FROM tasks WHERE kind='project' AND lifecycle='active' ORDER BY created_at,id").all();
  if (!projects.length) return;
  const settings = readAgentsSettings(root);
  const worker = settings.ok ? defaultAiStack(settings.config)[0] : undefined;
  const reply = savedReplyLanguage(root);
  const locale = (reply ? matchUiLocale([reply]) : savedHistoryLocale(root)) === 'ja' ? 'ja' : 'en';
  const source = instructionLessons(locale, worker ? {
    agent: worker.agent, model: worker.values.model ?? null, effort: worker.values.effort ?? null,
  } : null);
  const existing = new Map(listBundleAutomations(db, null).filter(item => item.builtin === key).map(item => [item.project, item]));
  const digest = automationBundleDigest(source.files), at = now.toISOString();
  let prepared: ReturnType<typeof prepareAutomationVersion> | undefined;

  for (const row of projects) {
    const project = String(row.external_id), current = existing.get(project);
    if (current && !settings.ok) continue;
    // Compare provenance as well as content. Restoring a system version opts back into updates.
    if (current && (current.latest === digest || bundleVersion(db, current.uuid, current.latest).savedBy.kind !== 'system')) continue;
    const bundle = prepared ??= prepareAutomationVersion(root, source.files, now, false);
    const saved = current ? saveBundleAutomation(db, current, bundle, system, at)
      : createBundleAutomation(db, project, source.name, bundle, system, at, undefined, key);
    if (current && !current.enabled) continue;
    try {
      bundleLifecycle(db, root, saved.automation, { kind: 'enabled', acknowledge: false }, system, now);
    } catch (error) {
      if (!(error instanceof Problem && error.reason?.kind === 'automation_builtin_ai_unavailable')) throw error;
      bundleLifecycle(db, root, saved.automation, { kind: 'disabled', reason: 'ai_unavailable' }, system, now);
    }
  }
}
