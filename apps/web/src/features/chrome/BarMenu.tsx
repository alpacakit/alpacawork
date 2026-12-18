import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DialogCloseButton, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { FaceSwitch } from "./FaceSwitch";
import { UpdateMark, useGearLabel, useOpenSettingsFromGear } from "@/features/update/UpdateView";
import { analysisViewSurface } from "@/features/analysis/lazy";
import { automationsFaceSurface } from "@/features/automations/lazy";
import { projectDialogSurface, settingsDialogSurface } from "@/features/panels/lazy";
import { countUse } from "@/features/telemetry/count";
import { preloadOnIntent, usePreloadWhenOpen } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { moveMenuFocus } from "./menu-move";
import { PresenceGlyph, PresencePopup, usePresenceWords } from "./PresenceMenu";
import { HowItWorksPopup, useHowItWorksShown } from "./HowItWorks";
import { ProjectChoices, ProjectHeadingContent, useProjectHeading } from "./ProjectMenu";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openSearchAndFocus } from "./search-ref";

const BAR_MENU_SURFACES = [analysisViewSurface, automationsFaceSurface, settingsDialogSurface, projectDialogSurface] as const;

export function BarMenu({ open, onOpenChange, present, ready = true }: { open: boolean; onOpenChange: (open: boolean) => void; present: () => Promise<void>; ready?: boolean }) {
  usePreloadWhenOpen(open, BAR_MENU_SURFACES);
  const { t } = useTranslation(["chrome", "automations"]);
  const { name, elsewhere, headMark, elsewhereLabel } = useProjectHeading();
  const automations = useViewStore(state => !!state.automations);
  const searchLabel = automations ? t("automations:search.label") : t("toolbar.searchLabel");
  const gearLabel = useGearLabel();
  const openSettings = useOpenSettingsFromGear();
  const { presence, short } = usePresenceWords();
  const [presenceOpen, setPresenceOpen] = useState(false);
  const howShown = useHowItWorksShown();
  const [howOpen, setHowOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => onOpenChange(false);
  // What opens a surface of its own does so once the menu has gone, so the focus comes back to ☰ first.
  const then = (action: () => void) => { close(); requestAnimationFrame(action); };
  const openSearchFromMenu = () => {
    countUse("search");
    openSearchAndFocus(close);
  };
  const row = (mark: string, icon: ReactNode, label: ReactNode, action: () => void, end?: ReactNode, name?: string, intent?: ReturnType<typeof preloadOnIntent>) =>
    <button type="button" role="menuitem" {...{ [`data-bar-menu-${mark}`]: "" }} aria-label={name} {...intent} onClick={action} className={cn(menuRow(false), "gap-3 px-2.5")}>
      <span className="flex size-5 flex-none items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {end}
    </button>;
  const menuLabel = name ? `${t("appBar.menu")}: ${name}` : t("appBar.menu");
  return <>
    <h1 className="min-w-0 flex-1" title={name ?? undefined}>
      <Button ref={trigger} variant="ghost" size="bar" data-bar-menu-trigger data-guide-part="settings" aria-haspopup="dialog" aria-expanded={open}
        aria-label={menuLabel} aria-description={elsewhereLabel} title={name ?? t("appBar.menu")}
        className="w-auto max-w-full min-w-0 justify-start gap-2.5 px-2 text-left narrow:w-auto" onClick={() => onOpenChange(!open)}>
        {/* A new version is told by ☰'s corner while the gear is in the menu. */}
        <span className="relative inline-flex flex-none text-muted"><Icon name="menu" /><UpdateMark /></span>
        {ready
          ? <ProjectHeadingContent name={name} headMark={headMark} elsewhere={elsewhere} />
          : <RegionSkeleton shape="title" className="min-w-0 flex-1" />}
      </Button>
    </h1>
    {/* Mounted while open: closing unmounts it, and focus goes back to what opened it. */}
    {open && <Drawer open onOpenChange={onOpenChange}>
      <DrawerContent data-bar-menu>
        <div className="flex h-13.5 flex-none items-center justify-between gap-2 ps-4 pe-3">
          <DialogTitle className="text-base font-semibold">alpacawork</DialogTitle>
          <DialogCloseButton />
        </div>
        <FaceSwitch className="flex-none px-3 pb-2" onChose={close} />
        <div className="flex-none px-3 pb-2.5">
          <button
            type="button"
            data-bar-menu-search
            onClick={openSearchFromMenu}
            className="flex h-control-md w-full cursor-pointer items-center gap-2 rounded-md border border-lit-line bg-field px-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-ink active:bg-press"
          >
            <Icon name="search" className="size-4 flex-none" />
            <span className="min-w-0 flex-1 truncate text-left">{searchLabel}</span>
          </button>
        </div>
        <div role="menu" aria-label={t("projects.menu")} onKeyDown={moveMenuFocus}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line p-1">
          <ProjectChoices onDone={close} focusBack={trigger} />
        </div>
        <div role="menu" aria-label={t("appBar.menu")} onKeyDown={moveMenuFocus} className="flex-none border-t border-line p-1">
          {howShown && row("how-it-works", <Icon name="info" className="size-4" />, t("howItWorks.button"), () => then(() => setHowOpen(true)))}
          {row("presence", <PresenceGlyph state={presence.state} />, t("presence.menuLabel"), () => then(() => setPresenceOpen(true)),
            <span className="flex flex-none items-center gap-1 text-sm text-soft">{short}<Icon name="right" className="size-4" /></span>)}
          {row("settings", <span className="relative inline-flex"><Icon name="settings" className="size-4" /><UpdateMark /></span>,
            t("appBar.settings"), () => then(openSettings), undefined, gearLabel, preloadOnIntent(settingsDialogSurface))}
        </div>
      </DrawerContent>
    </Drawer>}
    {howOpen && <HowItWorksPopup anchorRef={trigger} align="start" onClose={() => setHowOpen(false)} />}
    {presenceOpen && <PresencePopup anchorRef={trigger} align="start" present={present} onClose={() => setPresenceOpen(false)} />}
  </>;
}
