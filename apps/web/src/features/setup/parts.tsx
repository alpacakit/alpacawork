import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

/** The buttons under a step's settings: Back on the left, then the other way on, then the step's own. A phone stacks
 * them, its own first, at the end of the content (never fixed over a field being typed in). */
export function StepButtons({ back, other, children, failure }: { back?: { onClick: () => void; disabled?: boolean }; other?: ReactNode; children: ReactNode; failure?: ReactNode }) {
  const { t } = useTranslation("setup");
  return <div className="mt-6 border-t border-line pt-5">
    {failure}
    {/* A phone reads it bottom up (the step's own button first, Back last), from the order a computer shows. */}
    <div className="flex items-center gap-3 narrow:flex-col-reverse narrow:items-stretch">
      {back && <Button type="button" variant="quiet" disabled={back.disabled} onClick={back.onClick}
        className="hang-start touch-target-y narrow:self-start">
        <Icon name="left" className="size-3.5" />{t("back")}</Button>}
      <div className="ml-auto flex items-center gap-3 narrow:contents">{other}{children}</div>
    </div>
  </div>;
}

/** The button a step is for, and the desktop app's offer after it: a finger's size, the whole row on a phone. */
export function StepAction({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button size="touch" className={cn("px-6 narrow:w-full", className)} {...props} />;
}

/** The mark on what the setup recommends. */
export function RecommendedMark({ id, className }: { id?: string; className?: string }) {
  const { t } = useTranslation("setup");
  return <Tag id={id} data-setup-recommended tone="recommended" className={className}>{t("recommended")}</Tag>;
}

export function FailureLine({ text, detail }: { text: string; detail: string }) {
  return <Message tone="error" size="line" className="mb-3" title={text} description={detail || undefined} />;
}

/** Announces a setup read while its decorative placeholder is on screen. */
export function Loading({ children, className }: { children?: ReactNode; className?: string }) {
  const { t } = useTranslation("ui");
  return <div data-setup-loading role="status" aria-label={t("loading")} aria-busy="true" className={className}>
    <div aria-hidden="true" className={children ? undefined : "animate-placeholder"}>
      {children ?? [0, 1].map(row => <div key={row} className="flex h-20 items-center gap-3 border-b border-line">
        <span className="size-10 rounded-control bg-placeholder" />
        <span className="flex-1 space-y-2"><span className="block h-4 w-28 rounded-control bg-placeholder" /><span className="block h-3 w-40 rounded-control bg-placeholder" /></span>
      </div>)}
    </div>
  </div>;
}
