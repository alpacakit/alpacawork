import { useState, useSyncExternalStore } from "react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Sentences } from "@/components/ui/sentences";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { RolesPicture } from "@/features/guide/RolesPicture";
import { askApartFromGuides } from "@/features/guide/guide-state";
import { LearnLevels, useGuideRows } from "@/features/guide/learn";
import { useProjects } from "@/data/queries";
import { deviceValue } from "@/lib/device-storage";
import { useCoarsePointer } from "@/lib/input-capabilities";
import { openSettings, useDialogStore } from "@/state/dialog-store";

/**
 * Whether the project menu offers How to use, kept on this browser: shown until the person hides it from its own card,
 * and shown again from settings (General).
 */
export const howItWorksShown = deviceValue<boolean>("alpacawork.howItWorks", {
  read: (raw) => raw === "hidden" ? false : raw === "shown" ? true : null,
  write: (shown) => shown ? "shown" : "hidden",
}, true);

export const useHowItWorksShown = () => useSyncExternalStore(howItWorksShown.subscribe, howItWorksShown.get);

/**
 * The card: the walkthroughs by level, and under them what else there is to see or ask for. The roles' link turns the
 * card to who does what (RolesPicture). It stands by what opened it (`anchorRef`: the menu's trigger).
 */
export function HowItWorksPopup({ anchorRef, side, align = "end", onClose }: {
  anchorRef: React.RefObject<HTMLElement | null>; side?: "left"; align?: "start" | "center" | "end"; onClose: () => void;
}) {
  const { t } = useTranslation(["chrome", "reader", "panels", "tree"]);
  const [roles, setRoles] = useState(false);
  const rows = useGuideRows(onClose), touched = useCoarsePointer();
  const own = useProjects().some(project => project.title !== SAMPLE_PROJECT_NAME);
  // Ways on from here that are not walkthroughs, one line each.
  const more = [
    { key: "roles", label: t("howItWorks.roles"), run: () => setRoles(true) },
    ...touched ? [] : [{ key: "phone", label: t("howItWorks.phone"), run: () => { onClose(); openSettings("apps"); } }],
    ...rows.some(row => row.done && row.level !== "first") ? [{ key: "own", label: t("howItWorks.own"),
      // What to carry over is asked where there is a project of their own to carry it to; until then, one is made.
      run: () => { onClose(); if (own) askApartFromGuides(t("tree:guide.ownRequest", { project: SAMPLE_PROJECT_NAME })); else useDialogStore.getState().openProject(); } }] : [],
  ];
  const name = (role: "coordinator" | "self" | "member") => t(`reader:reportFeed.row.tag.${role}`);
  // Each written out, so the extractor reads the keys.
  const roleWords = [[name("coordinator"), t("howItWorks.coordinator")], [name("self"), t("howItWorks.owner")],
    [name("member"), t("howItWorks.member")]] as const;
  const title = roles ? t("howItWorks.title") : t("howItWorks.button");
  return <Popup open onOpenChange={next => { if (!next) onClose(); }} label={title} heading={title}
    side={side} align={align} pad="card" className="w-120" anchorRef={anchorRef}>
    {/* Named, so the picture can tell a narrow card (a phone's sheet) by its width. */}
    <div data-how-it-works-card className="@container/roles flex flex-col gap-3 text-sm">
      {roles ? <>
        <RolesPicture />
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
          {roleWords.map(([role, words]) => <div key={role} className="contents">
            <dt className="font-semibold whitespace-nowrap">{role}</dt>
            <dd className="m-0"><Sentences words={words} /></dd>
          </div>)}
        </dl>
        <p className="m-0 text-muted"><Sentences words={t("howItWorks.child")} /></p>
        <div><Button variant="quiet" className="hang-start" onClick={() => setRoles(false)}>
          <Icon name="left" className="size-3.5" />{t("howItWorks.back")}</Button></div>
      </> : <>
        <LearnLevels rows={rows} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3">{more.map(({ key, label, run }) =>
          <Button key={key} variant="ref" data-how-to-more={key} className="touch-target-y" onClick={run}>{label}</Button>)}</div>
        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-xs text-muted"><Sentences words={t("howItWorks.hideHint", { settings: t("chrome:appBar.settings"), tab: t("panels:settings.tabs.general"), name: t("panels:settings.personal.howItWorks") })} /></span>
          <Button variant="quiet" data-how-it-works-hide className="flex-none"
            onClick={() => { howItWorksShown.set(false); onClose(); }}>{t("howItWorks.hide")}</Button>
        </div>
      </>}
    </div>
  </Popup>;
}
