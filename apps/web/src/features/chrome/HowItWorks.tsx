import { useRef, useState, useSyncExternalStore } from "react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { RolesPicture } from "@/features/guide/RolesPicture";
import { deviceValue } from "@/lib/device-storage";

/**
 * Whether the bar offers How it works, kept on this browser: shown until the person hides it from its own card, and
 * shown again from settings (General).
 */
export const howItWorksShown = deviceValue<boolean>("alpacawork.howItWorks", {
  read: (raw) => raw === "hidden" ? false : raw === "shown" ? true : null,
  write: (shown) => shown ? "shown" : "hidden",
}, true);

export const useHowItWorksShown = () => useSyncExternalStore(howItWorksShown.subscribe, howItWorksShown.get);

/** The bar's How it works: a button with its name, which opens the card (HowItWorksPopup). Gone while hidden. */
export function HowItWorksButton() {
  const { t } = useTranslation("chrome");
  const shown = useHowItWorksShown();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!shown) return null;
  return <>
    {/* In a narrow bar only the icon, so the project's name keeps its room; the name stays in the label and tooltip. */}
    <Button ref={trigger} variant="ghost" data-how-it-works aria-haspopup="dialog" aria-expanded={open}
      aria-label={t("howItWorks.button")} title={t("howItWorks.button")}
      onClick={() => setOpen(value => !value)} className="flex-none gap-1.5 px-2 text-muted">
      <Icon name="info" className="size-4" />
      <span className="hidden text-sm @min-[48rem]:inline">{t("howItWorks.button")}</span>
    </Button>
    {open && <HowItWorksPopup anchorRef={trigger} onClose={() => setOpen(false)} />}
  </>;
}

/**
 * The card: who does what (RolesPicture) and a line on each role, then how a child Task reports, and the way to take the
 * button off the bar. It stands by what opened it (`anchorRef`: the bar's button, or the folded bar's menu button).
 */
export function HowItWorksPopup({ anchorRef, align = "end", onClose }: {
  anchorRef: React.RefObject<HTMLElement | null>; align?: "start" | "end"; onClose: () => void;
}) {
  const { t } = useTranslation(["chrome", "reader", "panels"]);
  const name = (role: "coordinator" | "self" | "member") => t(`reader:reportFeed.row.tag.${role}`);
  // Each written out, so the extractor reads the keys.
  const roles = [[name("coordinator"), t("howItWorks.coordinator")], [name("self"), t("howItWorks.owner")],
    [name("member"), t("howItWorks.member")]] as const;
  return <Popup open onOpenChange={open => { if (!open) onClose(); }} label={t("howItWorks.title")} heading={t("howItWorks.title")}
    align={align} className="w-[27rem] p-4" anchorRef={anchorRef}>
    {/* Named, so the picture can tell a narrow card (a phone's sheet) by its width. */}
    <div data-how-it-works-card className="@container/roles flex flex-col gap-3 text-sm">
      <RolesPicture tone="page" />
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        {roles.map(([role, words]) => <div key={role} className="contents">
          <dt className="font-semibold whitespace-nowrap">{role}</dt>
          <dd className="m-0">{words}</dd>
        </div>)}
      </dl>
      <p className="m-0 text-muted">{t("howItWorks.child")}</p>
      <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
        <span className="text-xs text-muted">{t("howItWorks.hideHint", { settings: t("chrome:appBar.settings"), tab: t("panels:settings.tabs.general"), name: t("panels:settings.personal.howItWorks") })}</span>
        <Button variant="ghost" data-how-it-works-hide className="flex-none"
          onClick={() => { howItWorksShown.set(false); onClose(); }}>{t("howItWorks.hide")}</Button>
      </div>
    </div>
  </Popup>;
}
