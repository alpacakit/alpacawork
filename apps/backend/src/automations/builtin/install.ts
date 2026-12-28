import { Problem } from '@alpacawork/core';
import { defaultUiLocale, uiLocales } from '@alpacawork/core/ui-language';
import { ControlStore } from '@alpacawork/db';
import { systemChangeReason } from '../../control/change-history-record.js';
import { savedLanguage } from '../../receiver/person-state.js';
import { AUTOMATION_SYSTEM_REASONS, automationBundleDigest, bundleLifecycle, bundleVersionEnableRefusal,
  bundleMaybeAutoApplyEdit, createBundleAutomation, readBuiltinAutomation, prepareAutomationVersion, saveBundleAutomation,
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

/** The version of a built-in this release ships, in the display language, and its digests in every language. */
function shippedVersion(root: string, source: Builtin['source']) {
  const locale = savedLanguage(root) ?? defaultUiLocale;
  const digests = uiLocales.map(each => automationBundleDigest(source(each).files));
  return { ...source(locale), digest: digests[uiLocales.indexOf(locale)]!, digests };
}

/**
 * Install or update the global built-in automations once for the whole workspace. A release that is new to one becomes
 * its latest version, also over a person's own edit, which stays among its versions. After that it leaves the version a
 * person chose alone; while the release is the latest version, it follows the display language, and one that waits for
 * review starts running once the review setting no longer asks for it.
 */
export function installBuiltins(root: string, now = new Date()) {
  for (const builtin of builtins) installBuiltin(root, builtin, now);
}

function installBuiltin(root: string, { key, source, enabled }: Builtin, now: Date) {
  try {
    const control = new ControlStore(root);
    try {
      const shipped = shippedVersion(root, source);
      const { files } = shipped;
      type Installed = NonNullable<ReturnType<typeof readBuiltinAutomation>>;
      const nameFor = (current: Installed) => current.renamed ? current.name : shipped.name;
      const isNew = (current: Installed) => current.shipped === null || !shipped.digests.includes(current.shipped);
      const needsUpdate = (current: Installed) => isNew(current)
        || shipped.digests.includes(current.latest) && (current.latest !== shipped.digest || current.name !== nameFor(current));
      const waits = ({ live, latest }: BundleAutomation) => live !== null && live !== latest && shipped.digests.includes(latest);
      const needsWork = control.read(db => {
        const current = readBuiltinAutomation(db, null, key);
        if (!current || needsUpdate(current) || waits(current)) return true;
        if (current.live === null) return false;
        return bundleVersionEnableRefusal(db, root, current, current.live, now)?.reason?.kind === 'automation_builtin_ai_unavailable';
      });
      if (!needsWork) return;
      const at = now.toISOString();
      control.write(db => {
        const current = readBuiltinAutomation(db, null, key);
        if (!current) {
          const bundle = prepareAutomationVersion(root, files, now, false);
          const { automation } = createBundleAutomation(db, null, shipped.name, bundle, system, at,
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
        if (needsUpdate(current)) {
          const bundle = prepareAutomationVersion(root, files, now, false);
          // With the language of the last update and its program still the latest, only the release's name can differ.
          const byRelease = isNew(current) || current.shipped === shipped.digest && current.latest === shipped.digest;
          ({ automation } = saveBundleAutomation(db, root, current, bundle, system, now,
            systemChangeReason(byRelease ? AUTOMATION_SYSTEM_REASONS.builtinUpdate : AUTOMATION_SYSTEM_REASONS.builtinLanguage), undefined,
            { name: nameFor(current), change: shipped.change }));
        }
        if (waits(automation)) automation = bundleMaybeAutoApplyEdit(db, root, automation, now);
        if (automation.live === null) return;
        if (bundleVersionEnableRefusal(db, root, automation, automation.live, now)?.reason?.kind === 'automation_builtin_ai_unavailable') {
          bundleLifecycle(db, root, automation, { kind: 'disabled', disabledReason: AUTOMATION_SYSTEM_REASONS.aiUnavailable },
            systemChangeReason(AUTOMATION_SYSTEM_REASONS.aiUnavailable), system, now);
        }
      });
    } finally { control.close(); }
  } catch (error) { console.error('Could not prepare built-in automation installation', error); }
}
