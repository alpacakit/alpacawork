import { useComposedRefs } from "radix-ui/internal";
import { useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { SetupStep } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { Tag } from "@/components/ui/tag";
import { reducedMotion } from "@/lib/motion";
import { watchLayerHeight } from "@/lib/scroll-away";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";

/** What the keyboard reaches is scrolled clear of the buttons standing over the foot of the page. */
function roomOverButtons(buttons: HTMLElement | null) {
  if (!buttons) return;
  const page = document.documentElement;
  const stop = watchLayerHeight(buttons, height => { page.style.scrollPaddingBottom = `${height}px`; });
  return () => { stop(); page.style.scrollPaddingBottom = ""; };
}

/** Opens a step with the keyboard in its panel: the button that led here is gone, and the keys that scroll then reach the
 * settings, wherever those scroll. */
function focusPanel(body: HTMLElement | null) { body?.focus({ preventScroll: true }); }

/** What the panel holds over its buttons, and with room beside the description (`setup-beside`) the one part of the setup
 * that scrolls, as a dialog's body does. */
export function PanelBody({ ref, children }: { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return <div ref={useComposedRefs(ref, measureScrollGutter, focusPanel)} tabIndex={-1} data-setup-body
    className="min-h-0 px-pane pt-pane pb-6 outline-none setup-beside:scroll-body setup-beside:pb-3">{children}</div>;
}

/** Shows that the settings go on under the buttons, and goes down to them: rows can end right at the panel's foot and read
 * as all there is, and a Mac hides its scrollbar. For the pointer alone, as a scrollbar is: the keys and a screen reader
 * reach the settings themselves. */
function MoreBelow({ body }: { body: HTMLElement | null }) {
  const more = useScrollMore(body, "y")?.includes("end");
  if (!body || !more) return null;
  return <Button type="button" variant="outline" size="icon" aria-hidden tabIndex={-1} data-setup-more
    className="absolute -top-4 left-1/2 -translate-x-1/2 rounded-full active:-translate-x-1/2"
    onPointerDown={event => event.preventDefault()}
    onClick={() => body.scrollBy({ top: body.clientHeight * 0.8, behavior: reducedMotion() ? "auto" : "smooth" })}>
    <Icon name="arrowDown" className="size-4" /></Button>;
}

/** A step: its settings, and under them its buttons: Back on the left, then the other way on, then the step's own (`action`).
 * The buttons stay in sight while the settings are longer than the room: under the part that scrolls, or, where the whole
 * page scrolls, at the foot of the screen. A phone gives the step's own a row, over the others. */
export function StepPanel({ name, back, other, action, notice, children }: {
  name: SetupStep; back?: { onClick: () => void; disabled?: boolean }; other?: ReactNode; action: ReactNode; notice?: ReactNode; children: ReactNode;
}) {
  const { t } = useTranslation("setup");
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  return <div data-setup-panel={name} className="flex min-h-0 flex-col">
    <PanelBody ref={setBody}>{children}</PanelBody>
    <div ref={roomOverButtons} data-setup-buttons className="sticky bottom-0 mx-pane flex-none border-t border-line surface-raised pt-5 pb-[max(--theme(--spacing-pane),var(--screen-foot))] narrow:pt-3">
      <MoreBelow body={body} />
      {notice}
      {/* A phone reads it bottom up (the step's own button first), from the order a computer shows. */}
      <div className="flex items-center gap-3 narrow:flex-wrap-reverse narrow:gap-y-2">
        {back && <Button type="button" variant="quiet" disabled={back.disabled} onClick={back.onClick}
          className="hang-start touch-target-y">
          <Icon name="left" className="size-3.5" />{t("back")}</Button>}
        {/* The other way on stands by the step's own button, and on a phone at the end of the line under it. */}
        <div className="ml-auto flex items-center gap-3 narrow:contents">{other && <div className="flex narrow:ms-auto">{other}</div>}{action}</div>
      </div>
    </div>
  </div>;
}

/** The button a step is for: a finger's size, the whole row on a phone. */
export function StepAction({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button size="touch" className={cn("px-6 narrow:w-full", className)} {...props} />;
}

/** The mark on what the setup recommends. */
export function RecommendedMark() {
  const { t } = useTranslation("setup");
  return <Tag data-setup-recommended tone="recommended">{t("recommended")}</Tag>;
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
