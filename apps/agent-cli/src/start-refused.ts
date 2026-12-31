import type { RunAvailability } from '@alpacawork/contract/run-failure';

/** A start refused for a recognized cause. No conversation opens to tell it, so the bridge tells it as a failed turn. */
export class StartRefused extends Error {
  constructor(message: string, readonly availability: RunAvailability) { super(message); }
}
