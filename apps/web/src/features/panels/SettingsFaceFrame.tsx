import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { giveFocusBackLater, openerChain } from "@/lib/focus-return";
import { ScrollEdgeBox } from "@/lib/scroll-edge";
import { cn } from "@/lib/utils";
import { useDialogBack, useDialogStore } from "@/state/dialog-store";

export const SETTINGS_FACE_COLUMN = "mx-auto w-full max-w-(--reading-column)";

export function SettingsFaceHeader({ title, children, detail }: { title: string; children?: ReactNode; detail?: ReactNode }) {
  const { t } = useTranslation();
  const close = useDialogStore(state => state.close);
  const back = useDialogBack();
  const behindSettings = useDialogStore(state => state.behind.at(-1)?.kind === "settings");
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = header.current;
    if (!node) return;
    const doc = node.ownerDocument;
    const opener = openerChain(doc.activeElement);
    return () => { if (node.contains(doc.activeElement) || doc.activeElement === doc.body) giveFocusBackLater(opener, doc.defaultView); };
  }, []);
  return <header ref={header} data-inbox-tabbar className="flex min-w-0 gap-2 px-3">
    {back && <BackButton label={behindSettings ? t("panels:settings.title") : t("dialog.back")} onClick={back} />}
    <span className={cn("flex-none px-1 text-sm font-semibold text-ink", children && "border-e border-line pe-3")}>{title}</span>
    {detail && <span className="flex-none border-s border-line ps-3 text-sm tabular-nums text-soft">{detail}</span>}
    {children}
    <Button type="button" variant="ghost" size="icon" aria-label={t("dialog.close")} className="ms-auto size-8 flex-none"
      onClick={() => close()}>
      <Icon name="close" />
    </Button>
  </header>;
}

export function SettingsFaceBody({ children, ...props }: ComponentProps<typeof ScrollEdgeBox>) {
  return <ScrollEdgeBox tabIndex={0} data-settings-face-scroll {...props}
    className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 [scrollbar-gutter:stable_both-edges]", props.className)}>
    <div className={cn(SETTINGS_FACE_COLUMN, "py-6")}>{children}</div>
  </ScrollEdgeBox>;
}

export function SettingsFaceHeading({ children }: { children: ReactNode }) {
  return <h2 className="m-0 text-lg font-semibold text-ink">{children}</h2>;
}
