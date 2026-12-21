import { Problem } from '@alpacawork/core';
import { defaultUiLocale } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { savedLanguage } from '../../receiver/person-state.js';
import { AUTOMATION_SYSTEM_REASONS, automationBundleDigest, bundleLifecycle, createBundleAutomation, readBuiltinAutomation,
  prepareAutomationVersion, saveBundleAutomation, systemChangeReason, type BundleAutomation } from '../bundle-store.js';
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
      const candidate = control.read(db => readBuiltinAutomation(db, null, key));
      if (!needsInstall(candidate) && !(candidate?.systemVersion && candidate.enabled)) return;
      const at = now.toISOString();
      control.write(db => {
        const current = readBuiltinAutomation(db, null, key);
        if (current && !current.systemVersion) return;
        let automation: BundleAutomation;
        if (!current || needsInstall(current)) {
          const bundle = prepareAutomationVersion(root, files, now, false);
          ({ automation } = current
            ? saveBundleAutomation(db, current, bundle, system, at,
              systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinUpdate), undefined, name)
            : createBundleAutomation(db, null, name, bundle, system, at,
              systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinInstall), undefined, key));
        } else automation = current;
        if (current && !current.enabled) return;
        try {
          bundleLifecycle(db, root, automation, { kind: 'enabled', acknowledge: false },
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.builtinEnable), system, now);
        } catch (error) {
          if (!(error instanceof Problem && error.reason?.kind === 'automation_builtin_ai_unavailable')) throw error;
          bundleLifecycle(db, root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.aiUnavailable },
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.aiUnavailable), system, now);
        }
      });
    } finally { control.close(); }
  } catch (error) { console.error('Could not prepare built-in automation installation', error); }
}
