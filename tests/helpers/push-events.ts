import { scopedSettingDefaults } from '@alpacawork/contract';
import { deriveHeldEvents, holdingKeys, type PushKind, type PushSettings } from '@alpacawork/backend/test-dist/receiver/push.js';

/** Notice settings in which every project notifies of the same kinds: the product defaults, with `kinds` changed. */
export const pushSettings = (language: PushSettings['language'] = 'en', kinds: Partial<Record<PushKind, boolean>> = {}): PushSettings =>
  ({ language, notifies: (_task, kind) => kinds[kind] ?? scopedSettingDefaults[kind] });

/** The notices of the Tasks that hold one now and were not seen before. */
export function deriveEvents(seen: Parameters<typeof deriveHeldEvents>[0], current: Parameters<typeof holdingKeys>[0],
  balls: Parameters<typeof holdingKeys>[1], settings: PushSettings) {
  return deriveHeldEvents(seen, holdingKeys(current, balls), settings);
}
