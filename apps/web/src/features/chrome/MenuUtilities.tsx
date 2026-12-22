import { useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { settingsDialogSurface } from "@/features/panels/lazy";
import { UpdateMark, useGearLabel, useOpenSettingsFromGear } from "@/features/update/UpdateView";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { HowItWorksPopup, useHowItWorksShown } from "./HowItWorks";
import { PresenceGlyph, PresencePopup, usePresenceWords } from "./PresenceMenu";

export const MENU_ACTION_SPACE = "gap-2.5 px-2.5 narrow:gap-3";
export const MENU_ACTION_MARK = "flex w-5 flex-none items-center justify-center text-muted";

/** What the project menu holds under the projects, on a computer and a phone alike: search, notifications, settings. */
export function useMenuUtilities({ present, triggerRef, close, search, searchLabel, searchKey }: {
  present: () => Promise<void>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  close: () => void;
  search: () => void;
  searchLabel: string;
  searchKey?: string;
}): { rows: ReactNode; popups: ReactNode } {
  const { t } = useTranslation("chrome");
  const gearLabel = useGearLabel();
  const openSettings = useOpenSettingsFromGear();
  const { presence, short } = usePresenceWords();
  const howShown = useHowItWorksShown();
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  // What opens a surface of its own does so once the menu has gone, so the focus comes back to the trigger first.
  const then = (action: () => void) => { close(); requestAnimationFrame(action); };
  const row = (mark: string, icon: ReactNode, label: ReactNode, action: () => void, end?: ReactNode, name?: string, intent?: ReturnType<typeof preloadOnIntent>) =>
    <button type="button" role="menuitem" {...{ [`data-bar-menu-${mark}`]: "" }} aria-label={name} {...intent} onClick={action} className={cn(menuRow(false), MENU_ACTION_SPACE)}>
      <span className={MENU_ACTION_MARK}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {end}
    </button>;
  return {
    rows: <div role="group" aria-label={t("appBar.menu")} className="flex-none border-t border-line p-1">
      {row("search", <Icon name="search" className="size-4" />, searchLabel, search,
        searchKey && <kbd className="flex-none font-sans text-xs text-soft">{searchKey}</kbd>)}
      {howShown && row("how-it-works", <Icon name="info" className="size-4" />, t("howItWorks.button"), () => then(() => setHowOpen(true)))}
      {row("presence", <PresenceGlyph state={presence.state} />, t("presence.menuLabel"), () => then(() => setPresenceOpen(true)),
        <span className="flex flex-none items-center gap-1 text-sm text-soft">{short}<Icon name="right" className="size-4" /></span>)}
      {row("settings", <span className="relative inline-flex"><Icon name="settings" className="size-4" /><UpdateMark /></span>,
        t("appBar.settings"), () => then(openSettings), undefined, gearLabel, preloadOnIntent(settingsDialogSurface))}
    </div>,
    popups: <>
      {howOpen && <HowItWorksPopup anchorRef={triggerRef} align="start" onClose={() => setHowOpen(false)} />}
      {presenceOpen && <PresencePopup anchorRef={triggerRef} align="start" present={present} onClose={() => setPresenceOpen(false)} />}
    </>,
  };
}
