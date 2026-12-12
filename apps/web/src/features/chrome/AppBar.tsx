import { isSearchShown, useViewStore } from "@/state/view-store";
import { countUse } from '@/features/telemetry/count';
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useFrameSelector } from "@/data/workspace-store";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { flushSync } from "react-dom";
import { cancelPendingSearch, focusSearchInput } from "./search-ref";
import { cn } from "@/lib/utils";
import { useSearchWords } from "./SearchField";
import { PresenceMenu } from './PresenceMenu';
import { LimitsMenu } from './LimitsMenu';
import { ProjectMenu } from "./ProjectMenu";
import { FaceSwitch } from "./FaceSwitch";
import { OfflineMark } from "./OfflineMark";
import { useOfflineShown } from "@/data/reach";
import { UpdateMark, useGearLabel, useOpenSettingsFromGear } from "@/features/update/UpdateView";
import { BarMenu } from "./BarMenu";
import { HowItWorksButton } from "./HowItWorks";
import { usePresenceActivity } from "@/data/presence";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

const NAME = "min-w-0 text-left text-lg font-semibold";

/**
 * Whether the bar folds: under 34rem of its own width (a portrait phone) the bar on
 * one row would leave the name about eight characters, so what is not read at a glance goes into the menu.
 */
const barFolds = (width: number, rem: number): boolean => width < 34 * rem;

/** barFolds for the bar's box, measured before it is painted and again as it is resized. */
function useFolded(bar: React.RefObject<HTMLElement | null>): boolean {
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => {
    const box = bar.current;
    if (!box) return;
    const measure = () => {
      // A box not laid out yet (no width) is not a limit.
      if (!box.clientWidth) return;
      const style = getComputedStyle(box);
      const width = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setFolded(barFolds(width, parseFloat(getComputedStyle(document.documentElement).fontSize)));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [bar]);
  return folded;
}

export function AppBar() {
  const searchShown = useViewStore(isSearchShown);
  const { label: searchLabel } = useSearchWords();
  const ready = useFrameSelector(data => data !== null);
  const offline = useOfflineShown();
  const gearLabel = useGearLabel();
  const openSettings = useOpenSettingsFromGear();
  const bar = useRef<HTMLElement>(null);
  const folded = useFolded(bar);
  const [menu, setMenu] = useState(false);
  // The page reports the person's presence while it is open, whether the notification button is in the bar or folded.
  const present = usePresenceActivity();
  // The menu is the folded bar's: unfolded, it has closed, and folding again does not open it.
  if (!folded && menu) setMenu(false);

  return (
    <header ref={bar} data-bar-folded={folded || undefined} className="flex min-h-13.5 w-full flex-none items-center px-3 py-2">
      <div className="flex w-full min-w-0 items-center gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {folded && <BarMenu open={menu} onOpenChange={setMenu} present={present} />}
          {ready ? <>
            <ProjectMenu className={NAME} onOpen={folded ? () => setMenu(true) : undefined} />
            {!folded && <FaceSwitch />}
          </> : <RegionSkeleton shape="title" />}
        </div>
        <div className="ms-auto flex flex-none items-center">
          {/* What the bar reports comes first: out of reach, the screen's one offline mark; then how much of its plan the
              agent work goes on with has used (a press shows every agent's). */}
          <div className="flex min-w-0 items-center">
            {offline && <OfflineMark />}
            <LimitsMenu />
          </div>
          {/* The bar's face. On a phone every button here is a 36px place (44px tall), so their marks stand 20px apart. */}
          <div className="flex flex-none items-center">
            <Button variant="ghost" size="bar" data-search-toggle aria-label={searchLabel} title={searchLabel}
              aria-expanded={searchShown} className={cn("w-9 flex-none", folded && "press-end -me-3")}
              onClick={() => { if (searchShown) cancelPendingSearch(); flushSync(() => useViewStore.getState().toggleSearch()); if (!searchShown) { countUse('search'); focusSearchInput(); } }}>
              <Icon name="search" />
            </Button>
            {!folded && <>
              {/* How it works: who does what, in a card; there until the person hides it from that card. */}
              <HowItWorksButton />
              <PresenceMenu present={present} />
              {/* The gear ends its icon on the list's right edge, as each line's last icon does (press-end); on a phone its
                  36px place ends at the screen's edge, so its icon ends as near the edge as the name starts from the other. */}
              <Button
                variant="ghost"
                size="bar"
                className="press-end narrow:me-[-0.75rem] narrow:w-9"
                aria-label={gearLabel}
                title={gearLabel}
                data-guide-part="settings"
                onClick={openSettings}
              >
                {/* A new version, one under way or one that failed is told by the gear's corner mark. */}
                <span className="relative inline-flex"><Icon name="settings" /><UpdateMark /></span>
              </Button>
            </>}
          </div>
        </div>
      </div>
    </header>
  );
}
