import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { DialogCloseButton, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { Bar as SkeletonBar, RegionSkeleton } from "@/components/ui/skeleton";
import { useFrameSelector } from "@/data/workspace-store";
import { FaceSwitch } from "./FaceSwitch";
import { analysisViewSurface } from "@/features/analysis/lazy";
import { automationsFaceSurface } from "@/features/automations/lazy";
import { changeHistoryFaceSurface } from "@/features/change-history/lazy";
import { projectDialogSurface, settingsDialogSurface } from "@/features/panels/lazy";
import { countUse } from "@/features/telemetry/count";
import { usePreloadWhenOpen } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { moveMenuFocus } from "./menu-move";
import { useMenuUtilities } from "./MenuUtilities";
import { ProjectChoices } from "./ProjectMenu";
import { openSearchAndFocus } from "./search-ref";

const BAR_MENU_SURFACES = [analysisViewSurface, automationsFaceSurface, changeHistoryFaceSurface, settingsDialogSurface, projectDialogSurface] as const;

export function BarMenu({ open, onOpenChange, present, triggerRef }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  present: () => Promise<void>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  usePreloadWhenOpen(open, BAR_MENU_SURFACES);
  const { t } = useTranslation(["chrome", "automations"]);
  const ready = useFrameSelector(data => data !== null);
  const automations = useViewStore(state => !!state.automations);
  const searchLabel = automations ? t("automations:search.label") : t("toolbar.searchLabel");
  const close = () => onOpenChange(false);
  const openSearchFromMenu = () => {
    countUse("search");
    openSearchAndFocus(close);
  };
  const { rows, popups } = useMenuUtilities({ present, triggerRef, close, search: openSearchFromMenu, searchLabel });
  return <>
    {/* Mounted while open: closing unmounts it, and focus goes back to what opened it. */}
    {open && <Drawer open onOpenChange={onOpenChange}>
      <DrawerContent data-bar-menu>
        <div className="flex h-13.5 flex-none items-center justify-end gap-2 ps-4 pe-3">
          <DialogTitle className="sr-only">alpacawork</DialogTitle>
          <DialogCloseButton />
        </div>
        {ready ? (
          <FaceSwitch className="flex-none px-3 pb-2" onChose={close} />
        ) : (
          <div
            aria-hidden="true"
            data-bar-menu-faces-skeleton
            className="animate-placeholder flex flex-none items-center gap-2 px-3 pb-2"
          >
            {["w-10", "w-12", "w-14", "w-14"].map((width, index) => (
              <span key={index} className="flex h-9 items-center px-1.5">
                <SkeletonBar className={cn("h-3.5", width)} />
              </span>
            ))}
          </div>
        )}
        <div role="menu" aria-label={t("projects.menu")} onKeyDown={moveMenuFocus} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line p-1">
            {ready ? <ProjectChoices onDone={close} focusBack={triggerRef} /> : <RegionSkeleton shape="rows" className="px-2 py-1" />}
          </div>
          {rows}
        </div>
      </DrawerContent>
    </Drawer>}
    {popups}
  </>;
}
