import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * One quiet mark that turns how something is read from one way to the other. Its glyph is the way it is read now; its
 * name and tip say what a press does next. It is a square of a control's height unless its place gives it another size
 * (`className`). `mark` names it whatever it shows.
 */
function ViewMark({ mark, icon, label, onPress, disabled, className }: {
  mark: "layout" | "source" | "wrap" | "fold"; icon: IconName; label: string; onPress: () => void; disabled?: boolean; className?: string;
}) {
  return <Button variant="quiet" size="icon" data-view-mark={mark} aria-label={label} title={label} disabled={disabled} onClick={onPress} className={className}>
    <Icon name={icon} className="size-3.5" />
  </Button>;
}

/** Whether long lines wrap at their frame's edge or run on past it. What holds the lines owns the state. */
export function WrapToggle({ wrapped, onWrap, disabled, className }: {
  wrapped: boolean; onWrap: (wrapped: boolean) => void;
  /** Nothing shown now has lines to wrap: it keeps its place. */
  disabled?: boolean; className?: string;
}) {
  const { t } = useTranslation("reader");
  return <ViewMark mark="wrap" icon={wrapped ? "wrap" : "unwrap"} label={wrapped ? t("viewMarks.unwrap") : t("viewMarks.wrap")}
    onPress={() => onWrap(!wrapped)} disabled={disabled} className={className} />;
}

/** The marks' faces in a diff's own row: 28px, a phone's or a finger's 36px. What stands in line with them takes their height or width. */
export const VIEW_MARK_HEIGHT = "min-h-7 narrow:min-h-9 pointer-coarse:min-h-9";
export const VIEW_MARK_WIDTH = "w-7 narrow:w-9 pointer-coarse:w-9";
const FACE = "size-7 narrow:size-9 pointer-coarse:size-9";
/** 4px apart, 8px for a finger, whose 44px reach ends halfway to the next 36px face (HEAD_MARK_GAP is for 32px ones). */
const ROW = "flex shrink-0 items-center gap-1 narrow:gap-2 pointer-coarse:gap-2 [--touch-room-x:--spacing(1)]";

type Choice<T> = { value: T; onChange: (next: T) => void };

/**
 * How a diff or a document is read, as one row of marks in one order wherever it stands: side by side or in one column,
 * a document as it reads or as written, long lines wrapped or whole, every file open or closed. A place gives only the
 * choices it has. `among`: they stand in a head's row of icon buttons, at those buttons' size and gaps.
 */
export function ViewMarks({ split, source, wrap, open, among, className }: {
  split?: Choice<boolean> | false;
  source?: Choice<boolean> | false;
  wrap?: Choice<boolean> & { disabled?: boolean } | false;
  /** Whether any file is open: a press closes them all, else opens them all. */
  open?: Choice<boolean> | false;
  among?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("reader");
  if (!split && !source && !wrap && !open) return null;
  const face = among ? undefined : FACE;
  return <span data-view-marks="" className={cn(among ? "contents" : ROW, className)}>
    {split && <ViewMark mark="layout" icon={split.value ? "columns" : "rows"} label={split.value ? t("viewMarks.unified") : t("viewMarks.split")}
      onPress={() => split.onChange(!split.value)} className={face} />}
    {source && <ViewMark mark="source" icon={source.value ? "code" : "preview"} label={source.value ? t("viewMarks.rendered") : t("viewMarks.source")}
      onPress={() => source.onChange(!source.value)} className={face} />}
    {wrap && <WrapToggle wrapped={wrap.value} onWrap={wrap.onChange} disabled={wrap.disabled} className={face} />}
    {open && <ViewMark mark="fold" icon={open.value ? "fold" : "unfold"} label={open.value ? t("viewMarks.foldAll") : t("viewMarks.unfoldAll")}
      onPress={() => open.onChange(!open.value)} className={face} />}
  </span>;
}
