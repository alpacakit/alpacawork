import { useState, useSyncExternalStore } from "react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { RolesPicture } from "@/features/guide/RolesPicture";
import { restartGuide } from "@/features/guide/guide-state";
import { LearnList, useDone, useFeatureRows, type LearnRow } from "@/features/guide/learn";
import { useGuideScreen } from "@/features/guide/use-guide";
import { deviceValue } from "@/lib/device-storage";
import { openSettings } from "@/state/dialog-store";

/**
 * Whether the project menu offers How to use, kept on this browser: shown until the person hides it from its own card,
 * and shown again from settings (General).
 */
export const howItWorksShown = deviceValue<boolean>("alpacawork.howItWorks", {
  read: (raw) => raw === "hidden" ? false : raw === "shown" ? true : null,
  write: (shown) => shown ? "shown" : "hidden",
}, true);

export const useHowItWorksShown = () => useSyncExternalStore(howItWorksShown.subscribe, howItWorksShown.get);

/** About how long the first request takes, from sending it to its result. */
const REQUEST_MINUTES = 5;

/**
 * The card: one row for each thing to learn, with its walkthrough or its screen. The roles' row turns the card to who
 * does what (RolesPicture). It stands by what opened it (`anchorRef`: the menu's trigger).
 */
export function HowItWorksPopup({ anchorRef, align = "end", onClose }: {
  anchorRef: React.RefObject<HTMLElement | null>; align?: "start" | "end"; onClose: () => void;
}) {
  const { t } = useTranslation(["chrome", "reader", "panels"]);
  const [roles, setRoles] = useState(false);
  const computer = useGuideScreen() === "computer";
  const requestDone = useDone("computer");
  const features = useFeatureRows(onClose);
  const open = t("howItWorks.open");
  const rows: LearnRow[] = [
    ...computer ? [{ key: "request", title: t("howItWorks.request"), lead: t("howItWorks.requestLead"), minutes: REQUEST_MINUTES, done: requestDone,
      action: { label: t("howItWorks.try"), run: () => { onClose(); restartGuide(); } } }] : [],
    ...features,
    { key: "snippets", title: t("howItWorks.snippets"), lead: t("howItWorks.snippetsLead", { mark: SNIPPET_MARK }),
      action: { label: open, run: () => { onClose(); openSettings("snippets"); } } },
    { key: "roles", title: t("howItWorks.roles"), lead: t("howItWorks.rolesLead"),
      action: { label: open, run: () => setRoles(true) } },
  ];
  const name = (role: "coordinator" | "self" | "member") => t(`reader:reportFeed.row.tag.${role}`);
  // Each written out, so the extractor reads the keys.
  const roleWords = [[name("coordinator"), t("howItWorks.coordinator")], [name("self"), t("howItWorks.owner")],
    [name("member"), t("howItWorks.member")]] as const;
  const title = roles ? t("howItWorks.title") : t("howItWorks.button");
  return <Popup open onOpenChange={next => { if (!next) onClose(); }} label={title} heading={title}
    align={align} pad="card" className="w-120" anchorRef={anchorRef}>
    {/* Named, so the picture can tell a narrow card (a phone's sheet) by its width. */}
    <div data-how-it-works-card className="@container/roles flex flex-col gap-3 text-sm">
      {roles ? <>
        <RolesPicture tone="page" />
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
          {roleWords.map(([role, words]) => <div key={role} className="contents">
            <dt className="font-semibold whitespace-nowrap">{role}</dt>
            <dd className="m-0">{words}</dd>
          </div>)}
        </dl>
        <p className="m-0 text-muted">{t("howItWorks.child")}</p>
        <div><Button variant="quiet" className="hang-start" onClick={() => setRoles(false)}>
          <Icon name="left" className="size-3.5" />{t("howItWorks.back")}</Button></div>
      </> : <>
        <LearnList rows={rows} />
        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-xs text-muted">{t("howItWorks.hideHint", { settings: t("chrome:appBar.settings"), tab: t("panels:settings.tabs.general"), name: t("panels:settings.personal.howItWorks") })}</span>
          <Button variant="quiet" data-how-it-works-hide className="flex-none"
            onClick={() => { howItWorksShown.set(false); onClose(); }}>{t("howItWorks.hide")}</Button>
        </div>
      </>}
    </div>
  </Popup>;
}
