import type { RunId } from '@alpacawork/contract';
import { compareRunIds } from '@alpacawork/contract/run';

type RequestRun = { id: RunId; state: string; into?: RunId | null };

/** The first Run created for a request, independent of later attempts or placement order. */
export function rememberRequestRun<Run extends RequestRun>(first: Map<string, Run>, request: string, run: Run) {
  const held = first.get(request);
  if (!held || compareRunIds(run, held) < 0) first.set(request, run);
}

/** A joined Run is only an admission. Its original execution is the one it joined. */
export function requestRecipient<Run extends RequestRun>(run: Run | undefined, lookup: (id: RunId) => Run | undefined): Run | undefined {
  return run?.state === 'joined' && run.into ? lookup(run.into) ?? run : run;
}
