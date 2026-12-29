import { useContext, useLayoutEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { create } from "zustand";
import { useWriteDisabled } from "@/data/queries";
import { ExampleList } from "@/components/ui/example-list";
import { Message } from "@/components/ui/message";
import { Sentences } from "@/components/ui/sentences";
import { askInDraft } from "@/features/coordinator/editor/draft";
import { automationRequest } from "@/features/guide/guides";
import { SurfaceShown } from "@/features/inbox/desk-tabs";

/** The requests to start from where a view has no automation to show: each makes one that view then shows. */
const EXAMPLES = {
  any: ["waiting", "improve", "finished"],
  clock: ["waiting", "improve", "week"],
  event: ["finished", "failed", "outside"],
} as const;
type Kind = keyof typeof EXAMPLES;

/** How many views show the requests now. */
const useViewsShowing = create(() => 0);

/** The requests in a view of its own. */
export function AutomationExamples({ of }: { of: Kind }) {
  const shown = useContext(SurfaceShown);
  useLayoutEffect(() => {
    if (!shown) return;
    useViewsShowing.setState(count => count + 1);
    return () => useViewsShowing.setState(count => count - 1);
  }, [shown]);
  return <Requests of={of} />;
}

/** The requests in the task list's column, which stands beside those views: they are left to a view that shows them. */
export function AutomationColumnExamples() {
  return useViewsShowing(count => count > 0) ? null : <Requests of="any" />;
}

/** Requests that make an automation, as they are asked: a press puts one in the input, for the person to change and send. */
function Requests({ of }: { of: Kind }) {
  const { t } = useTranslation("automations");
  const { t: tree } = useTranslation("tree");
  if (useWriteDisabled()) return null;
  const requests = {
    waiting: automationRequest(tree as TFunction), improve: t("examples.improve"), week: t("examples.week"),
    finished: t("examples.finished"), failed: t("examples.failed"), outside: t("examples.outside"),
  };
  return <div data-automation-examples={of} className="mx-auto w-full max-w-xl">
    <p className="m-0 mb-2 text-xs text-muted"><Sentences words={t("examples.lead")} /></p>
    <ExampleList examples={EXAMPLES[of].map(name => ({ name, label: requests[name], words: requests[name] }))} onPick={askInDraft} />
  </div>;
}

/** A view with no automation to show: what is missing, and requests that fill it. */
export function AutomationsEmpty({ of, title, description, actions }: { of: Kind; title: string; description?: string; actions?: ReactNode }) {
  return <div data-automation-empty={of} data-motion-key="empty" className="pb-4">
    <Message tone="empty" size="region" title={<Sentences words={title} />} description={description && <Sentences words={description} />} />
    <AutomationExamples of={of} />
    {actions && <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">{actions}</div>}
  </div>;
}
