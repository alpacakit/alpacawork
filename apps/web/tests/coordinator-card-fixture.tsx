import { useRef } from 'react';
import { CoordinatorCard } from '../src/features/coordinator/CoordinatorCard';
import { useNarrow } from '../src/state/view-store';

/** Match the workbenches' composer slots when rendering the card on its own. */
export function TestCoordinatorCard() {
  const phone = useNarrow();
  const host = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  if (phone) return <CoordinatorCard />;
  return <>
    <div ref={host}><div ref={main} /><div ref={input} /><div ref={chat} /></div>
    <CoordinatorCard column={{ host, main, input, chat, ready: true, maximize: { maximized: false, toggle: () => {} } }} />
  </>;
}
