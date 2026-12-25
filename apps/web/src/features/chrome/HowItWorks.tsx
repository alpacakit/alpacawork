import { useState, useSyncExternalStore } from "react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { Tag } from "@/components/ui/tag";
import { RolesPicture } from "@/features/guide/RolesPicture";
import { automationRequest, checksRequest } from "@/features/guide/guide-definition";
import { guideStages, restartGuide, startTour } from "@/features/guide/guide-state";
import { useGuideScreen } from "@/features/guide/use-guide";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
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

/** Runs a row's action on the page: from settings, once settings have closed. */
const onPage = (action: () => void) => {
  if (useDialogStore.getState().dialog?.kind === "settings") useDialogStore.getState().close(action);
  else action();
};
/** A walkthrough read to its end on this browser. */
const useDone = (guide: keyof typeof guideStages) => {
  const stage = useDeviceValue(guideStages[guide]);
  return stage?.stage === "done" && !!stage.read;
};

type Row = { key: string; title: string; lead: string; done?: boolean; actions: { label: string; run: () => void }[] };

/**
 * The card: one row for each thing to learn, with its walkthrough or its screen. The roles' row turns the card to who
 * does what (RolesPicture). It stands by what opened it (`anchorRef`: the menu's trigger).
 */
export function HowItWorksPopup({ anchorRef, align = "end", onClose }: {
  anchorRef: React.RefObject<HTMLElement | null>; align?: "start" | "end"; onClose: () => void;
}) {
  const { t } = useTranslation(["chrome", "reader", "panels", "tree"]);
  const [roles, setRoles] = useState(false);
  const computer = useGuideScreen() === "computer";
  const requestDone = useDone("computer"), automationDone = useDone("automation"), checksDone = useDone("checks");
  const go = (action: () => void) => () => { onClose(); onPage(action); };
  const open = t("howItWorks.open"), tryIt = t("howItWorks.try");
  const rows: Row[] = [
    ...computer ? [{ key: "request", title: t("howItWorks.request"), lead: t("howItWorks.requestLead"), done: requestDone,
      actions: [{ label: tryIt, run: go(restartGuide) }] }] : [],
    { key: "automation", title: t("howItWorks.automation"), lead: t("howItWorks.automationLead"), done: automationDone,
      actions: [{ label: tryIt, run: go(() => startTour("automation", automationRequest(t as TFunction))) }] },
    { key: "checks", title: t("howItWorks.checks"), lead: t("howItWorks.checksLead"), done: checksDone,
      actions: [{ label: open, run: () => { onClose(); openSettings("checks"); } },
        { label: tryIt, run: go(() => startTour("checks", checksRequest(t as TFunction))) }] },
    { key: "snippets", title: t("howItWorks.snippets"), lead: t("howItWorks.snippetsLead", { mark: SNIPPET_MARK }),
      actions: [{ label: open, run: () => { onClose(); openSettings("snippets"); } }] },
    { key: "roles", title: t("howItWorks.title"), lead: t("howItWorks.rolesLead"),
      actions: [{ label: open, run: () => setRoles(true) }] },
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
        <ul className="m-0 list-none divide-y divide-line p-0">
          {rows.map(row => <li key={row.key} data-how-to-row={row.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 first:pt-0">
            <span className="flex min-w-48 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2 font-semibold">{row.title}
                {row.done && <Tag data-how-to-done tone="ok-tint">{t("howItWorks.done")}</Tag>}</span>
              <span className="text-muted [word-break:auto-phrase]">{row.lead}</span>
            </span>
            <span className="ms-auto flex flex-none gap-2">
              {row.actions.map((action, at) => <Button key={action.label} data-how-to-action={action.label}
                variant={at === row.actions.length - 1 ? "outline" : "quiet"} onClick={action.run}>{action.label}</Button>)}
            </span>
          </li>)}
        </ul>
        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <span className="text-xs text-muted">{t("howItWorks.hideHint", { settings: t("chrome:appBar.settings"), tab: t("panels:settings.tabs.general"), name: t("panels:settings.personal.howItWorks") })}</span>
          <Button variant="quiet" data-how-it-works-hide className="flex-none"
            onClick={() => { howItWorksShown.set(false); onClose(); }}>{t("howItWorks.hide")}</Button>
        </div>
      </>}
    </div>
  </Popup>;
}
