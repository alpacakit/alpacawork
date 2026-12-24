import { useMemo } from 'react';
import type { CoordinatorNextLaunch } from '@alpacawork/contract/coordinator';
import { useFrameSelector } from '@/data/workspace-store';
import { useConversation } from './coordinator';

export type CoordinatorLaunch = { next: CoordinatorNextLaunch | null; ready: boolean };

/** The workspace and conversation must both be read before a missing launch means setup is needed. */
export function useCoordinatorLaunch(): CoordinatorLaunch {
  const read = useFrameSelector(data => data !== null);
  const conversation = useConversation(state => state.conversation);
  const next = conversation?.nextLaunch ?? null;
  const ready = read && conversation !== null;
  return useMemo(() => ({ next, ready }), [next, ready]);
}

export type CoordinatorAction = 'send' | 'sendAnswer' | 'checking' | 'setup';

/** The offered action describes the draft. Readiness to actually send still belongs to the sender. */
export function useCoordinatorAction(launch: CoordinatorLaunch, unreachable: boolean, draft: 'empty' | 'message' | 'answer'): CoordinatorAction {
  const checking = useConversation(state => !state.error || state.trying);
  if (!unreachable && !launch.next && draft !== 'empty') {
    if (launch.ready) return 'setup';
    if (checking && draft === 'answer') return 'checking';
  }
  return draft === 'answer' ? 'sendAnswer' : 'send';
}
