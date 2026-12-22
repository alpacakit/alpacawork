import { deriveHeldEvents, holdingKeys } from '@alpacawork/backend/test-dist/receiver/push.js';

/** The notices of the Tasks that hold one now and were not seen before. */
export function deriveEvents(seen: Parameters<typeof deriveHeldEvents>[0], current: Parameters<typeof holdingKeys>[0],
  balls: Parameters<typeof holdingKeys>[1], settings: Parameters<typeof deriveHeldEvents>[2]) {
  return deriveHeldEvents(seen, holdingKeys(current, balls), settings);
}
