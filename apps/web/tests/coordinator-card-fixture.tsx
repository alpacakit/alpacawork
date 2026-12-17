import { CoordinatorCard } from '../src/features/coordinator/CoordinatorCard';
import { useNarrow } from '../src/state/view-store';

/** Match the workbenches' coordinator placement when rendering the card on its own. */
export function TestCoordinatorCard() {
  const phone = useNarrow();
  if (phone) return <CoordinatorCard />;
  return <div className="grid h-dvh grid-cols-1 grid-rows-[minmax(0,1fr)_auto]">
    <CoordinatorCard column={{ maximize: { maximized: false, toggle: () => {} } }} />
  </div>;
}
