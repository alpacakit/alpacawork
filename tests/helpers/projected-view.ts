import { finishRecords } from '@alpacawork/backend/test-dist/receiver/record-work.js';
import { projectedViewSteps } from '@alpacawork/backend/test-dist/receiver/task-reads.js';

/** The opened row's view, read to its end without yielding. */
export const projectedView = (...args: Parameters<typeof projectedViewSteps>) => finishRecords(projectedViewSteps(...args));
