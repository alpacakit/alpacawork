import { Problem } from '@alpacawork/core';
import { defaultUiLocale, uiLocales } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { systemChangeReason } from '../../control/change-history-record.js';
import { savedLanguage } from '../../receiver/person-state.js';
import { AUTOMATION_SYSTEM_REASONS, automationBundleDigest, bundleLifecycle, bundleVersionEnableRefusal,
  createBundleAutomation, readBuiltinAutomation, prepareAutomationVersion, saveBundleAutomation,
  type BundleAutomation } from '../bundle-store.js';
import { instructionLessons } from './instruction-lessons/source.js';
import { sendBackCheck, weeklySkill, weeklySnippet } from './samples.js';

const system = { kind: 'system' } as const;

/** Every automation that comes with alpacawork; `enabled` is how a new one is installed. */
const builtins = [
  { key: 'instruction-lessons', source: instructionLessons, enabled: true },
  { key: 'send-back-check', source: sendBackCheck, enabled: false },
  { key: 'weekly-snippet', source: weeklySnippet, enabled: false },
  { key: 'weekly-skill', source: weeklySkill, enabled: false },
] as const;
type Builtin = typeof builtins[number];

/** Install or update the global built-in automations once for the whole workspace. */
export function installBuiltins(root: string, now = new Date()) {
  for (const builtin of builtins) installBuiltin(root, builtin, now);
}

function installBuiltin(root: string, { key, source, enabled }: Builtin, now: Date) {
  try {
    const control = new ControlStore(root);
    try {
      const locale = savedLanguage(root) ?? defaultUiLocale;
      const { name, files } = source(locale);
      const digest = automationBundleDigest(files);
      // The same program in another language: switching to it changes its words only, so it asks for no approval.
      const translation = (current: string) => uiLocales.some(other => other !== locale
        && automationBundleDigest(source(other).files) === current);
      // Restoring a system version opts back into updates.
      const needsInstall = (current: ReturnType<typeof readBuiltinAutomation>) =>
        !current || current.systemVersion && (current.latest !== digest || current.name !== name);
      const needsWork = control.read(db => {
        const current = readBuiltinAutomation(db, null, key);
        if (needsInstall(current)) return true;
        if (!current?.systemVersion || current.live === null) return false;
        return bundleVersionEnableRefusal(db, root, current, current.live, now)?.reason?.kind === 'automation_builtin_ai_unavailable';
      });
      if (!needsWork) return;
      const at = now.toISOString();
      control.write(db => {
        const current = readBuiltinAutomation(db, null, key);
        if (current && !current.systemVersion) return;
        if (!current) {
          const bundle = prepareAutomationVersion(root, files, now, false);
          const { automation } = createBundleAutomation(db, null, name, bundle, system, at,
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinInstall), undefined, key);
          if (!enabled) return;
          try {
            bundleLifecycle(db, root, automation, { kind: 'enabled' },
              systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinEnable), system, now);
          } catch (error) {
            if (!(error instanceof Problem && error.reason?.kind === 'automation_builtin_ai_unavailable')) throw error;
            bundleLifecycle(db, root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.aiUnavailable },
              systemChangeReason(AUTOMATION_SYSTEM_REASONS.aiUnavailable), system, now);
          }
          return;
        }
        let automation: BundleAutomation = current;
        if (needsInstall(current)) {
          const swapped = current.live === current.latest && translation(current.latest);
          const bundle = prepareAutomationVersion(root, files, now, false);
          ({ automation } = saveBundleAutomation(db, root, current, bundle, system, now,
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinUpdate), undefined, name));
          if (swapped && automation.live !== automation.latest) automation = bundleLifecycle(db, root, automation,
            { kind: 'enabled', approvedBy: 'auto' }, systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinUpdate), system, now);
        }
        if (automation.live === null) return;
        if (bundleVersionEnableRefusal(db, root, automation, automation.live, now)?.reason?.kind === 'automation_builtin_ai_unavailable') {
          bundleLifecycle(db, root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.aiUnavailable },
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.aiUnavailable), system, now);
        }
      });
    } finally { control.close(); }
  } catch (error) { console.error('Could not prepare built-in automation installation', error); }
}
