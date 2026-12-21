import { Problem } from '@alpacawork/core';
import { defaultUiLocale } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { systemChangeReason } from '../../control/change-history-record.js';
import { savedLanguage } from '../../receiver/person-state.js';
import { AUTOMATION_SYSTEM_REASONS, automationBundleDigest, bundleLifecycle, bundleVersionEnableRefusal,
  createBundleAutomation, readBuiltinAutomation, prepareAutomationVersion, saveBundleAutomation,
  type BundleAutomation } from '../bundle-store.js';
import { instructionLessons } from './instruction-lessons/source.js';

const key = 'instruction-lessons';
const system = { kind: 'system' } as const;

function builtinSource(root: string) {
  const locale = savedLanguage(root) ?? defaultUiLocale;
  return instructionLessons(locale);
}

/** Install or update the global built-in automation once for the whole workspace. */
export function installBuiltins(root: string, now = new Date()) {
  try {
    const control = new ControlStore(root);
    try {
      const { name, files } = builtinSource(root);
      const digest = automationBundleDigest(files);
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
          const bundle = prepareAutomationVersion(root, files, now, false);
          ({ automation } = saveBundleAutomation(db, root, current, bundle, system, now,
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinUpdate), undefined, name));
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
