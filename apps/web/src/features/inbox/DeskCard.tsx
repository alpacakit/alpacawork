import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CheckMark } from "@/components/ui/check-mark";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { cn } from "@/lib/utils";
import { foldCard, overviewLayout, useCardFolded, type InboxSectionKey } from "./overview-layout";
import { inboxTip } from "./ui/tooltip";

type DeskCardProps = {
  card: { key: InboxSectionKey; icon: IconName };
  label: string;
  count?: ReactNode;
  /** Of a card of checks: how many fail and how many are being checked now, said after the count. */
  checks?: { ng?: string; checking?: { word: string; n: string } };
  /** Said in place of the count while the card stands folded on a computer. */
  brief?: ReactNode;
  /** It holds a record the reader has yet to see, which it says while folded, and unfolded too when none of its lines is that record. */
  fresh?: boolean;
  unlisted?: boolean;
  /** Whether the tab that has all of it stands in view. */
  active?: boolean;
  /** Opens the tab that has all of it; a card without one is all there is. */
  openTab?: () => void;
  action?: ReactNode;
  /** The gear to the settings of what it shows. */
  gear?: ReactNode;
  /** A press on the body opens the tab too. */
  bodyOpensTab?: boolean;
  /** What a press on the body opens, where that is not the tab. */
  onPress?: () => void;
  /** Without any, the card is its heading. */
  children?: ReactNode;
};

/**
 * On a computer a card's heading is one press from edge to edge, and the mark at its end says what it does: it folds the
 * card to that line and back, for every task (overview-layout.ts). The tab that has all of it opens from a mark of its
 * own beside it; a card that is only its heading has nothing to fold, so there the whole line opens the tab.
 */
export function DeskCardFrame({ card, label, count, checks, brief, fresh, unlisted, action, gear, active, openTab, bodyOpensTab, onPress, children }: DeskCardProps) {
  const { t } = useTranslation("ui");
  const id = useId();
  const kept = useCardFolded(card.key);
  const folded = !children || kept;
  const counted = brief && folded ? undefined : count;
  const tabMark = children && openTab;
  const openLabel = t("deliverable.openInTab", { ns: "reader" });
  const line = (
    <>
      <span className="col-start-1 flex min-w-0 items-center gap-2">
        <Icon name={card.icon} data-widget-caption-icon />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {/* Where the figures do not fit after the name (a long word, a narrow column), they stand under it whole. Beside
              a brief the name keeps its own width, so the line stands still while the brief's room opens and closes. */}
          <span className={cn("flex items-center gap-x-2", !checks && "flex-wrap", brief ? "max-w-full flex-none" : checks ? "min-w-0 flex-1" : "min-w-0")}>
            <span title={label} className="min-w-0 max-w-full truncate text-sm font-semibold text-ink">{label}</span>
            {checks ? <CheckCounts count={counted} {...checks} />
              : counted !== undefined && <span data-widget-caption-count className="min-w-0 truncate tabular-nums">{counted}</span>}
          </span>
          {(brief || fresh) && (
            <span data-widget-brief data-shown={folded || unlisted || undefined} aria-hidden={!folded && !unlisted} className={brief ? undefined : "flex-none"}>
              <span className="flex min-w-0 items-center">
                {brief}
                {fresh && <NewDot aria-hidden="true" />}
              </span>
            </span>
          )}
        </span>
      </span>
      <span className="col-start-3 flex">
        {children ? <DisclosureChevron open={!folded} /> : openTab && <Icon name="right" className="-me-0.5 size-3 flex-none text-soft" />}
      </span>
    </>
  );
  const fold = () => overviewLayout.set(foldCard(overviewLayout.get(), card.key));
  const press = children ? fold : openTab;
  return (
    <section data-inbox-widget={card.key} data-motion-ground data-fold-surface="" aria-label={label} tabIndex={-1} className={cn("flex flex-col", GEAR_GIVES_WAY)}>
      <div data-widget-caption className="@container/caption grid flex-none items-center">
        {press ? (
          <button type="button" data-widget-heading {...(children ? { "aria-expanded": !folded, "aria-controls": id } : { "data-widget-open": card.key })}
            data-active={active && !children || undefined} onClick={press} className="focus-inset grid cursor-pointer grid-cols-subgrid items-center text-start">
            {line}
          </button>
        ) : <span data-widget-heading className="grid grid-cols-subgrid items-center">{line}</span>}
        {(action || gear || tabMark) && (
          // What is seen of the marks stands evenly, about 12px apart (20px for a finger). An icon's face has room round
          // it, so the gap stands only beside what has none: the framed button and the chevron. A press on it is the heading's.
          <span data-widget-caption-action className="pointer-events-none flex flex-none items-center gap-1.5 pointer-coarse:me-1 pointer-coarse:gap-3 [&_button]:pointer-events-auto">
            {action}
            {(gear || tabMark) && (
              <span className="flex [&_button]:size-6 pointer-coarse:[&_button]:size-8">
                {gear}
                {tabMark && (
                  <Button type="button" variant="quiet" size="icon" data-widget-open={card.key} data-active={active || undefined} className="data-active:bg-tint"
                    aria-label={`${label} ${openLabel}`} onClick={openTab} {...inboxTip(openLabel)}>
                    <Icon name="externalLink" className="size-4" />
                  </Button>
                )}
              </span>
            )}
          </span>
        )}
      </div>
      {children && (
        <DisclosureBody id={id} open={!folded}>
          <PressedBody label={label} onPress={bodyOpensTab ? openTab : onPress} opensTab={bodyOpensTab}>
            {children}
          </PressedBody>
        </DisclosureBody>
      )}
    </section>
  );
}

/**
 * The counts of a card of checks, on one line whatever they are: they change while checks run, and a second line would shift
 * the rows under it. Each stands whole or not at all, and what does not fit goes from the left: how many passed, which the
 * bar under the heading shows too. The line wraps from its end for that, and what wraps is cut off.
 */
function CheckCounts({ count, ng, checking }: { count: ReactNode } & NonNullable<DeskCardProps["checks"]>) {
  return (
    <span data-widget-check-counts className="flex h-lh min-w-0 flex-1 flex-row-reverse flex-wrap justify-end gap-x-2 overflow-hidden text-xs whitespace-nowrap tabular-nums">
      {checking && (
        <span data-widget-checking className="inline-flex items-center gap-1" title={checking.word}>
          <span className="hidden @max-[320px]/caption:inline-flex"><CheckMark look="checking" className="size-3" /></span>
          <span className="@max-[320px]/caption:sr-only">{checking.word}</span>
          <span aria-hidden="true" className="hidden @max-[320px]/caption:inline">{checking.n}</span>
        </span>
      )}
      {ng && <span data-widget-ng>{ng}</span>}
      {count !== undefined && <span data-widget-caption-count>{count}</span>}
    </span>
  );
}

/** While an empty card's guide has its button, the gear to the same screen gives way. Folded, the card shows its gear. */
export const GEAR_GIVES_WAY = "[&:has([data-card-set-up]):not(:has(:is([data-widget-heading],[data-widget-fold-head])[aria-expanded=false]))_[data-gear]]:hidden";

/** A card's body. With `onPress`, a press on it opens what the card is of, and a press on something in it that opens, that. */
export function PressedBody({ label, onPress, opensTab, children }: { label: string; onPress: (() => void) | undefined; opensTab?: boolean; children: ReactNode }) {
  const { t } = useTranslation("ui");
  return (
    <div data-widget-body className={cn("flex flex-col", onPress && "relative isolate")}>
      {/* The guide of an empty card is a press of its own. */}
      {onPress && <button type="button" {...(opensTab && { "data-widget-body-open": true })} aria-label={t("inbox.widgets.open", { name: label })} onClick={onPress}
        className="focus-inset absolute -z-1 cursor-pointer hover:bg-hover active:bg-press [&:has(+*_[data-card-set-up])]:hidden" />}
      <div className={onPress && "pointer-events-none [&_:is(a,button)]:pointer-events-auto"}>{children}</div>
    </div>
  );
}
