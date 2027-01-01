import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { SummaryGrid } from "./summary-grid";
import { CHECK_LINE } from "./check-look";
import { LIST_BOX } from "./list-row";

export function Bar({ className }: { className?: string }) {
  // Placeholder containers own the single fade-in animation; individual bars stay static to avoid per-bar animation work.
  return <span className={cn("block rounded-control bg-placeholder", className)} />;
}

/** A placeholder that fits the text's own width and follows its line breaks. */
export function PlaceholderText({ children, className }: { children: ReactNode; className?: string }) {
  return <span aria-hidden className={cn("rounded-control bg-placeholder text-transparent select-none box-decoration-clone", className)}>{children}</span>;
}

/**
 * The room of words still being read, among words already drawn: as wide as `words` (a stand-in of the same kind and
 * font), so the words that come take the room kept for them and nothing beside or under them moves. `shown`: a pale
 * block in the placeholder's motion, on the wait under way (WaitFrom); otherwise unseen, for words that may stay unread.
 */
export function HeldWords({ words, shown = false }: { words: string; shown?: boolean }) {
  const inside = useWaitFrom();
  const [at] = useState(() => shown && inside !== undefined
    ? { "--placeholder-at": `${Math.round(inside + PLACEHOLDER_WAIT_MS - performance.now())}ms` } as CSSProperties : undefined);
  return <span aria-hidden data-held-words data-placeholder-at={at ? "" : undefined} style={at} className={cn("select-none whitespace-nowrap text-transparent", shown && "animate-placeholder")}>
    {shown ? <PlaceholderText>{words}</PlaceholderText> : <span>{words}</span>}</span>;
}

/** Lengths the bars take row by row, fixed, so the blocks read as different lines without reading any data. */
const LENGTHS = ["w-3/5", "w-4/5", "w-1/2", "w-2/3", "w-3/4"];
const length = (row: number) => LENGTHS[row % LENGTHS.length];

/** One row of the icon-free, single-rail inbox task list: flush-left two-line title and aligned micro-grid metadata. */
function InboxListRow({ row }: { row: number }) {
  return (
    <li className="min-w-0 px-pane py-2">
      <div className="flex h-lh items-center gap-3 text-base">
        <Bar className={cn("h-3.5", length(row))} />
        <Bar className="ms-auto h-3 w-10 flex-none" />
      </div>
      <div className="mt-0.5 flex h-lh items-center gap-3 text-xs">
        <Bar className="h-3 w-6 flex-none" />
        <div className="w-(--layout-col-id) flex-none"><Bar className="h-3 w-8" /></div>
        <Bar className="h-3 w-16 flex-none" />
      </div>
    </li>
  );
}

/** The frame of a segmented band with icons (Seg's `iconBand`) and of its choices, shared with its placeholder. */
export const SEG_BAND = "frame-box-0.5 frame-lined border-line bg-well";
export const SEG_BAND_CHOICE = "justify-center rounded-inner narrow:min-h-8 pointer-coarse:min-h-8";

/**
 * The waiting-first home task list placeholder: folded In progress telemetry bar,
 * shared Seg mode switcher, then the day heading and single-rail two-line rows.
 */
function InboxListFace() {
  return (
    <div data-inbox-list-skeleton className="flex min-h-0 flex-1 flex-col">
      <div ref={measureScrollGutter} data-inbox-list-scroll className="min-h-0 flex-1 overflow-hidden">
        <section data-inbox-section="doing" className="mb-2">
          <div data-inbox-doing-card>
            <div data-inbox-doing-head className="flex items-center justify-between gap-3 px-[calc(var(--pane-inset)-1px)]">
              <div className="flex items-center gap-1">
                <Bar className="h-3.5 w-14" />
                <Bar className="h-3 w-4" />
              </div>
              <div className="flex items-center gap-2">
                <Bar className="h-3 w-8" />
                <Bar className="h-3 w-(--layout-col-rate)" />
                <Bar className="h-3 w-(--layout-col-bars)" />
              </div>
            </div>
          </div>
        </section>
        <div data-inbox-mode-bar className="mb-3 flex">
          <div className={cn("flex min-w-0 flex-1 gap-x-0.5", SEG_BAND)}>
            {[0, 1, 2].map(choice => <div key={choice} className={cn("flex min-h-7 flex-1 items-center gap-1.5", SEG_BAND_CHOICE)}>
              <Bar className="size-3.5 flex-none rounded-mark" /><Bar className="h-3 w-12" />
            </div>)}
          </div>
        </div>
        <section data-inbox-section="review">
          <div data-inbox-day-line className="mx-pane mb-0.5 box-content flex h-lh items-center gap-2 border-b border-line/75 pb-1 text-xs">
            <Bar className="h-3 w-10" />
            <Bar className="ms-auto h-3 w-14" />
          </div>
          <ul data-inbox-rows="review" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {[0, 1, 2, 3].map((row) => (
              <InboxListRow key={row} row={row} />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

/** An overview widget block matching the right panel / phone details sections (caption, figure or bar, scan rows).
 *  A phone row is as tall as a file's: its thumbnail with the sheet's row padding. */
export function OverviewWidgetFace({ primary }: { primary: boolean }) {
  return (
    <div className="flex flex-col">
      <div data-widget-caption className="flex items-center gap-2">
        <Bar className="size-4 flex-none rounded-mark" />
        <Bar className={cn("h-3.5", primary ? "w-20" : "w-16")} />
        {primary && <Bar className="ms-auto h-3 w-8" />}
      </div>
      {primary && (
        <div className="mt-2 space-y-2 ps-6">
          <Bar className="h-5 w-16" />
          <Bar className="h-1 w-full rounded-full" />
        </div>
      )}
      <div className="mt-2 flex flex-col">
        {[0, 1].map((row) => (
          <div key={row} className="flex h-(--control) items-center gap-2 narrow:h-13">
            <Bar className="size-4 flex-none rounded-full" />
            <Bar className={cn("h-3.5", length(row + (primary ? 0 : 2)))} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A row of the list as it stands: the state mark, then on a computer the ID and the title on one line, on a phone the
 * ID, the latest word and the time over the title. On a phone the two lines stand where the row's two lines of text will,
 * which leaves about as much room under the title as over the ID.
 */
function ListRow({ row }: { row: number }) {
  return <div data-skeleton-row className="flex h-7.75 items-center gap-1.5 border-b border-line pr-2 pl-5.5 narrow:h-12 narrow:items-start narrow:gap-2 narrow:pt-1 narrow:pr-3">
    <Bar className="size-3.5 flex-none narrow:size-4" />
    <div className="flex min-w-0 flex-1 items-center gap-1.5 narrow:flex-col narrow:items-stretch">
      <div className="flex flex-none items-center gap-2 narrow:h-4"><Bar className="h-3 w-10" /><Bar className="hidden h-3.5 flex-1 narrow:block" /><Bar className="hidden h-3.5 w-12 narrow:block" /></div>
      <Bar className={cn("h-3.5 narrow:h-4", length(row))} />
    </div>
  </div>;
}

/** A group's heading band (SectionHead), shared with its placeholder: the first, a later one, and what is pressed in
 *  it. A phone's heading is pressed on room that reaches up, so its words sit under the middle. */
export const SECTION_BAND = "flex h-8 items-baseline-last pb-1.5 narrow:h-11 narrow:items-center narrow:pb-0";
export const SECTION_BAND_LATER = "h-12 pt-4 narrow:h-13 narrow:pt-2";
export const SECTION_PRESS = "narrow:min-h-11 narrow:pt-3 narrow:pb-0.5";

/** An automation's row in the list, shared with its placeholder: the row, and its project's mark beside its lines. */
export const AUTOMATION_ROW = "flex items-center gap-3 py-2 narrow:gap-2";
export const AUTOMATION_ROW_GRID = "grid min-w-0 flex-1 grid-cols-[var(--lead)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5";

/** AutomationRow's placeholder: its name over what it does, and its switch. On a phone the day's counts take a line. */
function AutomationLine({ row }: { row: number }) {
  return <li data-skeleton-row className={cn(LIST_BOX, AUTOMATION_ROW)}>
    <div className={AUTOMATION_ROW_GRID}>
      <div className="flex h-lh items-center text-base"><Bar className="size-4 rounded-mark" /></div>
      <div className="flex h-lh items-center justify-between gap-4 text-base"><Bar className={cn("h-3.5 max-w-80", length(row))} /><Bar className="h-3 w-10 flex-none narrow:hidden" /></div>
      <div className="col-start-2 hidden h-lh items-center text-xs narrow:flex"><Bar className="h-3 w-12" /></div>
      <div className="col-start-2 flex h-lh items-center justify-between gap-4 text-xs"><Bar className={cn("h-3 max-w-96", length(row + 2))} /><Bar className="h-3 w-16 flex-none narrow:hidden" /></div>
    </div>
    <Bar className="h-5 w-8.5 flex-none rounded-full" />
  </li>;
}

/** The columns of a change's line (LineRow), shared with its placeholder: its mark, what changed, who made it so
 *  (under what changed, or beside it where the list is wide), when. */
export const LINE_GRID = "grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 py-2 @2xl/changes:grid-cols-[auto_minmax(0,3fr)_minmax(0,2fr)_auto]";
export const LINE_NAME_OVER = "col-span-2 @2xl/changes:col-span-1";
export const LINE_UNDER = "col-start-2 row-start-2 flex min-w-0 items-baseline gap-2 text-xs text-soft @2xl/changes:col-start-3 @2xl/changes:row-start-1 @2xl/changes:ps-4";
export const LINE_TIME = "col-start-3 text-xs text-soft tabular-nums @2xl/changes:col-start-4 @2xl/changes:row-start-1";

function ChangeLine({ row }: { row: number }) {
  return <li data-skeleton-row className={cn(LIST_BOX, LINE_GRID)}>
    <div className="lead h-lh self-start text-sm"><Bar className="size-3.5 rounded-mark" /></div>
    <div className={cn("flex h-lh items-center text-sm", LINE_NAME_OVER)}><Bar className={cn("h-3.5 max-w-80", length(row))} /></div>
    <div className={LINE_UNDER}><div className="flex h-lh items-center"><Bar className="h-3 w-24" /></div></div>
    <div className={cn(LINE_TIME, "row-start-2 flex h-lh items-center")}><Bar className="h-3 w-8" /></div>
  </li>;
}

/** A setting's row: its name and hint, and its control at the right, as SettingRow lays them out. */
function SettingLine({ row }: { row: number }) {
  return <div className="flex min-h-13 items-center gap-6 border-t border-line py-2 first:border-t-0 narrow:min-h-14">
    <div className="flex-1 space-y-2"><Bar className={cn("h-4", ["w-28", "w-36", "w-24", "w-32"][row % 4])} /><Bar className={cn("h-3", length(row + 2))} /></div>
    <Bar className="h-8 w-28 flex-none rounded-control" />
  </div>;
}

/**
 * A History row as ReportFeed draws it: its mark on the rail, its head (when, what and who) in a small line, then what
 * it holds (`children`), its words inset from the rail as the row's are. Rows stand one under another with no rule between.
 */
function HistoryRow({ children, words = true }: { children: ReactNode; /** Whether what it holds is inset as words are (a work's box is not). */ words?: boolean }) {
  return <li className="relative pb-1 pl-(--gutter)">
    <Bar className="absolute top-3.75 left-(--rail) size-2.5 -translate-x-1/2 rounded-full" />
    <div className="mt-2.75 flex h-4.5 items-center gap-2 px-(--history-inset)"><Bar className="h-3 w-7.5" /><Bar className="h-3 w-6" /><Bar className="h-3 w-20" /></div>
    {words ? <div className="px-(--history-inset)">{children}</div> : children}
  </li>;
}

/** The latest report, open: its title (two lines on a phone), how long it took, then its words. */
const ReportRow = () => <HistoryRow>
  <Bar className="mt-1.5 h-4 w-11/12" /><Bar className="mt-1.5 hidden h-4 w-2/5 narrow:block" />
  <Bar className="mt-2.5 h-3 w-20" />
  <div className="mt-4 space-y-2.5 pb-5"><Bar className="h-4 w-full" /><Bar className="h-4 w-full" /><Bar className="h-4 w-3/5" /></div>
</HistoryRow>;

/** A quiet row (a request, an error, a folded report): its head over a line of its words. */
const QuietRow = ({ row }: { row: number }) => <HistoryRow><div className="mt-1 pb-2.5"><Bar className={cn("h-4", length(row))} /></div></HistoryRow>;

/** A turn's work, folded: its head over the one line of its box (WorkRow). */
const WorkRow = () => <HistoryRow words={false}>
  <div className="mt-2.25 flex h-10 items-center rounded-box bg-well px-(--history-inset)"><Bar className="h-3 w-16" /><Bar className="ml-auto size-3" /></div>
</HistoryRow>;

/**
 * A turn's work as it stands (TurnWork): its heading over its columns, a line for each of its agents (`rows`), then the
 * first line of the work under them. Its heights are TurnWork's own, and turnWorkRoom's sum.
 */
function TurnWorkFace({ rows = 2 }: { rows?: number }) {
  return <div className="flex flex-col">
    <div className="flex h-14.5 items-end gap-3 px-4 pb-3 narrow:px-3 @xl:h-10"><div className="flex flex-1 flex-col items-start gap-2 @xl:flex-row @xl:items-center @xl:gap-3"><Bar className="h-3 w-16" /><Bar className="h-3 w-36" /></div><Bar className="h-3 w-24 flex-none" /></div>
    {Array.from({ length: rows }, (_, row) => <div key={row} className="flex h-9.25 items-center gap-2 border-t border-line px-4 narrow:px-3">
      <Bar className="size-2.5 flex-none rounded-full" /><Bar className="h-3 w-32" /><Bar className="ml-auto h-3 w-20" /></div>)}
    <div className="flex h-10 items-center border-t border-line px-4 narrow:h-11 narrow:px-3"><Bar className="h-3 w-40" /></div>
  </div>;
}
/** The same room with nothing drawn in it, inside an @container as wide. */
export const turnWorkRoom = (rows: number) => ({ className: "h-[calc(var(--room)+135px)] @xl:h-[calc(var(--room)+117px)] narrow:h-[calc(var(--room)+139px)]",
  style: { "--room": `${(rows - 1) * 37}px` } as CSSProperties });

/** How tall a turn's work stands while it is one line in a card (an embedded result footer, the working card). */
export const WORK_LINE_ROOM = "h-10 narrow:h-11";
/** A turn's work that is one line until it is opened. */
const TurnWorkLine = () => (
  <div className={cn("flex items-center px-card", WORK_LINE_ROOM)}>
    <Bar className="h-3 w-20" />
    <Bar className="ml-auto size-2.5" />
  </div>
);

/** Shared analysis layout classes so the live views and their loading placeholders keep the same tracks and spacing. */
export const ANALYSIS_LEADS = "grid grid-cols-2 gap-x-3 @min-pane-sm/analysis:grid-cols-4 @min-pane-sm/analysis:gap-x-6 @max-pane-sm/analysis:[&>*:nth-child(n+3)]:mt-5";
export const ANALYSIS_GRID = "grid grid-cols-1 gap-x-6 @min-pane-sm/analysis:grid-cols-[minmax(15rem,calc(33.333%_-_16px))_minmax(0,1fr)] @min-pane-lg/analysis:grid-cols-[minmax(15rem,calc(25%_-_18px))_minmax(0,1fr)]";
export const ANALYSIS_GRID_BODY = "col-start-1 row-start-2 mt-3 min-w-0 @min-pane-sm/analysis:col-start-2 @min-pane-sm/analysis:row-start-1 @min-pane-sm/analysis:mt-0";
export const ANALYSIS_ROW = "border-t border-line py-6 narrow:py-5";

/**
 * Coarse analysis placeholder: four lead metric blocks (two by two on mobile), the chart header row, and rows showing
 * where each heading and chart sits without individual bars or calendar cells.
 */
function AnalysisFace() {
  return <div>
    <div className={ANALYSIS_LEADS}>
      {[0, 1, 2, 3].map(at => <div key={at} className="min-w-0">
        <div className="flex h-5 items-center"><Bar className="h-3.5 w-20" /></div>
        <div className="mt-1 flex h-11 items-center narrow:h-8.5"><Bar className="h-7 w-24 narrow:h-5.5 narrow:w-18" /></div>
        <div className="mt-2 flex h-4 items-center"><Bar className="h-2.5 w-28 narrow:w-20" /></div>
      </div>)}
    </div>
    <div className="mt-7"><AnalysisSection /></div>
  </div>;
}

function AnalysisSection({ rows = 3 }: { rows?: number }) {
  return <div>
    <div className="mb-3 pt-3"><Bar className="h-4 w-32" /></div>
    {Array.from({ length: rows }, (_, row) => <div key={row} className={cn(ANALYSIS_GRID, ANALYSIS_ROW)}>
      <div className="col-start-1 min-w-0 space-y-3">
        <Bar className="h-4 w-28" />
        <Bar className="h-3 w-36 max-w-4/5" />
        <Bar className="h-3 w-28 max-w-3/5" />
      </div>
      <div className={ANALYSIS_GRID_BODY}>
        <Bar className="h-36 w-full rounded-control narrow:h-26" />
      </div>
    </div>)}
  </div>;
}

/** A list over the analysis: its title and days, its columns' names, then its rows (ID, title, day, value; where the list is narrow, the title over the rest). */
function AnalysisListRow({ row }: { row: number }) {
  return <div className="grid h-8.75 grid-cols-[44px_minmax(0,1fr)_48px_minmax(64px,auto)] items-center gap-x-3 border-b border-line @max-pane-sm/list:h-14 @max-pane-sm/list:grid-cols-[44px_minmax(0,1fr)_auto] @max-pane-sm/list:content-center @max-pane-sm/list:gap-y-2">
    <Bar className="h-3 w-9" /><Bar className={cn("h-3.5 @max-pane-sm/list:order-first @max-pane-sm/list:col-span-full", length(row))} /><Bar className="ms-auto h-3 w-8 @max-pane-sm/list:ms-0" /><Bar className="ms-auto h-3.5 w-14" />
  </div>;
}

/** The heading of a part of a run's page, over its line (SectionHead). */
const RunHead = ({ first = false }: { first?: boolean }) => <div className={cn("border-b border-line pb-1.5 text-xs", !first && "mt-6")}><div className="flex h-lh items-center"><Bar className="h-3 w-16" /></div></div>;
/** A line under it: its icon, its words, and what stands at its end. */
const RunRow = ({ row }: { row: number }) => <div className="flex items-center gap-2 border-b border-line py-2 text-sm last:border-b-0"><div className="flex h-lh min-w-0 flex-1 items-center gap-2">
  <Bar className="size-3.5 flex-none" /><Bar className={cn("h-3.5", length(row))} /></div><Bar className="h-3 w-8 flex-none" /></div>;

/** The shape of each region that waits for data, as it will stand once drawn; not every element, only where the blocks go. */
const SHAPES = {
  analysisOverview: () => <AnalysisFace />,
  analysisSection: () => <AnalysisSection />,
  // One of its rows by itself.
  analysisRow: () => <AnalysisSection rows={1} />,
  // The tasks behind a number: its days, its title, then its rows under their column names.
  analysisList: () => <div className="@container/list mt-1">
    <Bar className="h-6 w-48 narrow:hidden" /><Bar className="mt-2 h-3 w-32 narrow:mt-1" />
    <div className="mt-4 flex h-7 items-center gap-3 border-b border-line"><Bar className="h-2.5 w-9" /><Bar className="ms-auto h-2.5 w-20" /></div>
    {[0, 1, 2, 3, 4, 5, 6, 7].map(row => <AnalysisListRow key={row} row={row} />)}
  </div>,
  // More rows of such a list coming (its next page).
  analysisRows: () => <div>{[0, 1].map(row => <AnalysisListRow key={row} row={row} />)}</div>,
  // The share card: its date, lead number and smaller values, within the preview's aspect ratio.
  analysisCard: () => <div className="flex h-full flex-col justify-between p-1">
    <Bar className="h-2.5 w-2/5" />
    <Bar className="h-1/4 w-2/5 rounded-control" />
    <div className="grid grid-cols-3 gap-3 border-t border-line pt-2.5">
      {LENGTHS.slice(0, 3).map((width, index) => <div key={width} className="space-y-1.5">
        <Bar className={cn("h-2", width)} />
        <Bar className={cn("h-3", length(index + 2))} />
      </div>)}
    </div>
  </div>,
  // The automations' list: each group's heading, then its rows.
  automations: () => <div className="mt-2 narrow:mt-0">
    {[3, 2].map((count, group) => <div key={group}>
      <div className={cn(SECTION_BAND, group > 0 && SECTION_BAND_LATER)}>
        <div className={cn("flex items-center", SECTION_PRESS)}>
          <div className="flex h-lh items-center gap-3 ps-1 text-base"><Bar className="size-2 rounded-mark" /><Bar className="h-3.5 w-14" /></div>
        </div>
      </div>
      <ul className="m-0 list-none p-0">{Array.from({ length: count }, (_, at) => <AutomationLine key={at} row={group + at} />)}</ul>
    </div>)}
  </div>,
  // An automation's page down to its tabs, in the band they stand in. `rows`: the lines of its name (none where a tab names it).
  automationHead: (rows = 1) => <div>
    {rows > 0 && <div className="mb-1 flex h-lh items-center text-xl narrow:text-lg"><Bar className="h-5 w-1/2" /></div>}
    <div className="mb-1 flex min-h-control-sm items-center gap-3 text-sm"><Bar className="h-3.5 w-24" /><Bar className="h-3.5 w-32" /><Bar className="ms-auto h-5 w-8.5 rounded-full" /></div>
    <div className="-mx-1 flex items-center gap-1 px-1 py-2">{[0, 1, 2, 3, 4].map(tab => <div key={tab} className="flex h-7 items-center px-2 narrow:h-9"><Bar className="h-3.5 w-10" /></div>)}</div>
  </div>,
  // What stands under it: which results are shown, then the runs.
  automationRuns: () => <div><Bar className="mb-3 h-(--control) w-52" />{SHAPES.runs()}</div>,
  // What runs came to, by day (RunResults): the day's line, then a line each.
  runs: () => <div><RunHead first />{[0, 1, 2].map(row => <RunRow key={row} row={row} />)}</div>,
  // The change history's days (ChangeHistoryList): the day's line, then a line for each thing changed.
  changes: () => <div className="@container/changes"><div className="mx-auto flex max-w-6xl flex-col gap-3">
    {[4, 3].map((count, day) => <div key={day}>
      <div className="flex h-8 items-center border-b border-line text-xs"><Bar className="h-3 w-24" /><Bar className="ms-auto h-3 w-8" /></div>
      <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">{Array.from({ length: count }, (_, at) => <ChangeLine key={at} row={day + at} />)}</ul>
    </div>)}
  </div></div>,
  // The check catalog's top folders: each name over when its checks are needed.
  checkFolders: () => <div className="row-lines">{[0, 1].map(row => <div key={row} data-skeleton-row className={CHECK_LINE}>
    <div className="min-w-0 flex-1">
      <div className="flex h-lh items-center text-read"><Bar className={cn("h-4", ["w-24", "w-16"][row])} /></div>
      <div className="flex h-lh items-center text-xs"><Bar className={cn("h-3", length(row))} /></div>
    </div>
  </div>)}</div>,
  // The checks of an opened folder: a line each, with its ID.
  checkLines: () => <div className="row-lines">{[0, 1, 2].map(row => <div key={row} data-skeleton-row className={CHECK_LINE}>
    <div className="flex h-lh min-w-0 flex-1 items-center gap-2"><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3 w-8 flex-none" /></div>
  </div>)}</div>,
  // The app bar's project name.
  title: () => <Bar className="h-5 w-32 narrow:w-24" />,
  // The waiting-first inbox task list (unified two-line rows across desktop and phone).
  inboxList: () => <InboxListFace />,
  // Overview panel widget blocks (desktop right panel and phone inline details).
  overviewPrimary: () => <OverviewWidgetFace primary />,
  overviewSecondary: () => <OverviewWidgetFace primary={false} />,
  // Desktop detail column before a URL-addressed task is known: 44px tab bar, reader header row, title, then reports.
  reader: () => <>
    <div data-inbox-tabbar className="flex flex-none items-center">
      <div className="flex h-(--control) items-center gap-1 px-2">
        <Bar className="size-4 flex-none rounded-mark" />
        <Bar className="h-3.5 w-10" />
      </div>
    </div>
    <div className="pane-read flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex-none border-b border-line px-pane pt-2 pb-3">
        <div className="flex h-head items-center gap-2">
          <Bar className="h-3.5 w-12" />
          <Bar className="size-4 rounded-mark" />
          <div className="ml-auto flex items-center gap-2">
            <Bar className="size-4 rounded-mark" />
            <Bar className="size-4 rounded-mark" />
            <Bar className="ml-2 size-4 rounded-mark" />
          </div>
        </div>
        <div className="mt-2 pr-8"><Bar className="h-5.5 w-3/5" /></div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden px-pane py-2">{SHAPES.reports()}</div>
    </div>
  </>,
  // Desktop center column when no task is addressed in the URL: quiet empty-state placeholder matching InboxReader.
  readerEmpty: () => <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-8">
    <div className="flex flex-col items-center gap-2">
      <Bar className="size-10 rounded-full" />
      <Bar className="mt-0.5 h-4.5 w-40" />
      <Bar className="h-3.5 w-56" />
    </div>
  </div>,
  // Phone bottom sheet before a URL-addressed task is known: grip, 44px header, 44px tab row (+1px hairline), title, reports.
  sheetReader: () => <>
    <div className="flex h-3 flex-none items-end justify-center">
      <Bar className="h-1 w-9 rounded-control" />
    </div>
    <div className="flex-none px-3">
      <div className="flex min-h-11 items-center gap-2">
        <Bar className="h-3.5 w-12" />
        <Bar className="size-4 rounded-mark" />
        <div className="ml-auto flex items-center gap-3">
          <Bar className="size-4 rounded-mark" />
          <Bar className="size-4 rounded-mark" />
          <Bar className="size-4 rounded-mark" />
          <Bar className="size-4 rounded-mark" />
        </div>
      </div>
    </div>
    <div data-phone-nav>
      <div className="flex min-h-(--header-h) items-center gap-2">
        <div className="flex h-9 items-center gap-5 rounded-control bg-well px-3">
          <Bar className="h-3.5 w-7" />
          <Bar className="h-3.5 w-7" />
          <Bar className="h-3.5 w-10" />
        </div>
        <Bar className="mx-2 size-4 rounded-mark" />
      </div>
    </div>
    <div className="flex-none border-b border-line px-3 pb-1">
      <div className="flex h-[calc(var(--text-lg)*var(--text-lg--line-height))] items-center">
        <Bar className="h-5 w-4/5" />
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-hidden px-3 py-2">{SHAPES.reports()}</div>
  </>,
  // A task's History along its rail: the latest report open, a turn's work folded, then quiet rows.
  reports: () => <ol className="history-rail m-0 flex list-none flex-col p-0 pt-4">
    <ReportRow /><WorkRow /><QuietRow row={1} /><QuietRow row={3} />
  </ol>,
  // Only the unread History range, below the latest report or at the end of the pages already read: a turn's end, its work and what was asked.
  reportLines: () => <ol className="history-rail m-0 flex list-none flex-col p-0">
    <QuietRow row={0} /><WorkRow /><QuietRow row={1} /><QuietRow row={2} />
  </ol>,
  // A turn's work being read, with as many rows as it lists; and one that is a line until it is opened.
  turnWork: (rows = 2) => <TurnWorkFace rows={rows} />,
  turnWorkLine: () => <TurnWorkLine />,
  // The Task's figures on its Stats page: scope toggle, totals, token breakdown box, then models a row each.
  stats: () => <div className="pt-1"><Bar className="h-8 w-56 rounded-control" />
    <div className="mt-4 flex gap-x-10">{[0, 1].map(each => <div key={each}><Bar className="h-3 w-14" /><Bar className="mt-2 h-8 w-36" /></div>)}</div>
    <Bar className="mt-2.5 h-3 w-16" />
    <div className="mt-5 rounded-box border border-line bg-well px-3.5 py-3">
      <Bar className="h-3.5 w-24" />
      <Bar className="mt-2.5 h-1.5 w-full rounded-full" />
      <div className="mt-2.5 flex flex-col gap-1.5">{[0, 1, 2, 3].map(part => <div key={part} className="flex items-center gap-2"><Bar className="size-2 flex-none rounded-mark" /><Bar className="h-3 w-24" /><Bar className="ms-auto h-3 w-16" /></div>)}</div>
    </div>
    <Bar className="mt-6 mb-2 h-3.5 w-28" />
    {[0, 1, 2].map(row => <div key={row} className={cn("py-3 pe-6", row && "border-t border-line")}><div className="flex h-5 items-center gap-3"><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3.5 w-14 flex-none" /></div>
      <div className="mt-1.5 flex h-4 items-center"><Bar className="h-3 w-24" /><Bar className="ms-auto h-3 w-12" /></div><Bar className="mt-2.5 h-0.5 w-full rounded-full" /></div>)}</div>,
  // The Task's checklist on its Context page: a line for each check, its mark then its words.
  // Its folder's line, then its checks' lines at their own heights.
  checklist: () => <div className="border-y border-line py-1"><div className="flex h-9 items-center narrow:h-11"><Bar className="h-3.5 w-28" /></div>
    {[0, 1, 2].map(row => <div key={row} className="flex h-8 items-center gap-2 pl-3 narrow:h-11"><Bar className="size-4 flex-none rounded-full" /><Bar className={cn("h-3.5", length(row))} /></div>)}</div>,
  // A branch's rows coming in the task tree's panel (FamilyTree's FamilyRow): its state icon, ID and title, past where a fold mark stands.
  familyRows: (rows = 1) => <div>{Array.from({ length: rows }, (_, row) => <div key={row} data-skeleton-row className="my-0.5 flex h-7.5 items-center gap-2 pl-7.5 narrow:h-10 narrow:pl-10.5">
    <Bar className="size-4 flex-none" /><Bar className="h-3 w-9 flex-none" /><Bar className={cn("h-3.5", length(row))} /></div>)}</div>,
  // More rows of the list coming (a page scrolled to), in the title column.
  // What a trial run says: who passes and what would be done, under the rule that parts it from the events.
  trialResult: () => <SummaryGrid stackOnNarrow className="my-0 border-t border-line pt-4 text-sm">
    {[0, 1].map(row => <Fragment key={row}><dt><Bar className="h-lh w-16" /></dt><dd><Bar className="h-lh w-48 max-w-full" /></dd></Fragment>)}
  </SummaryGrid>,
  rows: (rows = 2) => <div className="flex flex-col">{Array.from({ length: rows }, (_, row) => <ListRow key={row} row={row} />)}</div>,
  // One line of words, as a card says that it has nothing (CardGuide).
  cardLine: () => <div data-card-words className="flex h-lh items-center text-sm"><Bar className="h-3.5 w-3/5" /></div>,
  // A Run's steps in their box: a line each, its mark then what it ran (RunSteps' StepList).
  runSteps: () => <div className="space-y-2 rounded-control border border-line bg-well px-2.5 py-2.5">
    {[0, 1, 2].map(row => <div key={row} className="flex items-center gap-1.5"><Bar className="size-2.5 flex-none rounded-full" /><Bar className={cn("h-3", length(row + 1))} /></div>)}
  </div>,
  // What one step ran and got back, in its own box (RunSteps' StepRow).
  runStep: () => <div className="space-y-2 rounded-control border border-line bg-well px-2.5 py-2.5">
    {[0, 1, 2].map(row => <Bar key={row} className={cn("h-3", length(row))} />)}
  </div>,
  // A run's title, on its page: one line, on a phone two.
  runTitle: () => <div className="mb-1 text-xl narrow:text-lg"><div className="flex h-lh items-center"><Bar className="h-5 w-4/5" /></div><div className="hidden h-lh items-center narrow:flex"><Bar className="h-5 w-2/5" /></div></div>,
  // What stands under it (RunPage): what the run changed, what it made, then its report.
  runParts: () => <div><RunHead first /><div>{[0, 1, 2].map(row => <RunRow key={row} row={row} />)}</div>
    <RunHead /><div><RunRow row={3} /></div>
    <RunHead /><div className="space-y-3 pt-4"><Bar className="h-4 w-full" /><Bar className="h-4 w-11/12" /><Bar className="h-4 w-4/6" /></div></div>,
  // A list of settings (General, Notifications, Advanced options): rows of a name over its hint, the control at the right.
  settingRows: (rows = 4) => <div>{Array.from({ length: rows }, (_, row) => <SettingLine key={row} row={row} />)}</div>,
  // AI: the two stacks in their boxes (a title, what it does, an add button), then the agents' heading and one agent.
  settingsAi: () => <div className="space-y-6">
    {[0, 1].map(box => <div key={box} className="rounded-box border border-line">
      <div className="space-y-2.5 px-5 pt-5 pb-4"><Bar className="h-4.5 w-40" /><Bar className={cn("h-3.5", length(box + 1))} /></div>
      <div className="border-t border-line px-5 py-4"><Bar className="h-8 w-36 rounded-control" /></div>
    </div>)}
    <div className="space-y-2.5"><Bar className="h-4.5 w-44" /><Bar className="h-3.5 w-2/3" /></div>
    <div className="flex h-17 items-center gap-3 rounded-box border border-line px-5"><Bar className="h-4 w-20" /><Bar className="h-3.5 w-24" /><Bar className="ms-auto h-6 w-11 rounded-full" /></div>
  </div>,
  // The offered skills, as setup and Settings list them: what it changes, how, its name; its action at the right.
  skills: () => <div>{[0, 1, 2].map(row => <div key={row} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 border-b border-line py-5 last:border-b-0 narrow:grid-cols-1">
    <div className="space-y-2.5"><Bar className={cn("h-4.5", ["w-56", "w-48", "w-64"][row])} /><Bar className="h-3.5 w-full" /><Bar className={cn("h-3.5", length(row))} /><Bar className="h-3 w-32" /></div>
    <Bar className="h-9 w-24 rounded-control narrow:hidden" />
  </div>)}</div>,
  // Settings' Resources (HostTab): whether the PC keeps up and what it is, its numbers in small frames (three across, two
  // where the page is narrow; the last widens over what its row leaves), then what is heavy now and when it was tight before.
  host: () => <div>
    <Bar className="mt-1 h-5 w-24" /><Bar className="mt-2.5 mb-3 h-3 w-64 max-w-full" />
    <div className="@container/host-tiles"><div className="grid grid-cols-3 gap-2 @max-[36rem]/host-tiles:grid-cols-2">
      {[0, 1, 2, 3].map(tile => <div key={tile} className={cn("h-32 space-y-2.5 rounded-box border border-line px-3 pt-3", tile === 3 && "col-span-3 @max-[36rem]/host-tiles:col-span-1")}>
        <Bar className="h-3 w-12" /><Bar className="h-6 w-20" /><Bar className="h-1.5 w-full" /></div>)}
    </div></div>
    <Bar className="mt-8 mb-3 h-4 w-28" />
    {[0, 1].map(row => <div key={row} className="flex h-13 items-center gap-6 border-t border-line"><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3.5 w-10" /></div>)}
    <Bar className="mt-8 mb-3 h-4 w-28" />
    <div className="flex h-13 items-center border-t border-line"><Bar className="h-3.5 w-3/4" /></div>
  </div>,
  // The Task's files: the deliverables' heading (a phone's tab names it), then a row each: its thumbnail and two lines,
  // which keep a row at the thumbnail's height as most rows are.
  files: () => <div className="pt-2">
    <div className="flex h-lh items-center border-b border-line box-content pb-2 text-sm narrow:hidden"><Bar className="h-3.5 w-16" /></div>
    {[0, 1, 2].map(row => <div key={row} className="flex items-center gap-3 border-b border-line py-3">
      <Bar className="aspect-[4/3] w-[4.5rem] flex-none" />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex h-lh items-center text-xs"><Bar className="h-3 w-24" /></div>
        <div className="flex h-lh items-center text-base"><Bar className={cn("h-3.5", length(row))} /></div>
      </div>
    </div>)}
  </div>,
  // A written body (a request's text).
  // A picture not yet read: one block about as tall as a screenshot is shown, so what follows it moves little when it comes.
  picture: () => <Bar className="h-72 w-full rounded-control" />,
  text: () => <div className="space-y-2.5"><Bar className="h-4 w-full" /><Bar className="h-4 w-11/12" /><Bar className="h-4 w-4/6" /></div>,
};

export type SkeletonShape = keyof typeof SHAPES;

/** How long a wait goes unseen: a read that ends sooner shows no placeholder at all. */
export const PLACEHOLDER_WAIT_MS = 150;

/**
 * One wait policy for an initial resource or a missing part: fast reads never flash a placeholder. `pending` may name
 * what is waited for: the wait then counts afresh when another thing is waited for, unless it has already run out.
 * `began`: when the wait this one is the rest of began, asked as this one starts (nothing: it starts now).
 */
export function useWaited(pending: boolean | string, wait = PLACEHOLDER_WAIT_MS, began?: () => number | undefined) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!pending) { setWaited(false); return; }
    const from = began?.();
    const timer = setTimeout(() => setWaited(true), from === undefined ? wait : Math.max(0, from + wait - performance.now()));
    return () => clearTimeout(timer);
  }, [pending, wait, began]);
  return !!pending && waited;
}

/** The wait that what is put on the page now is the rest of, where one is under way (a feed's first reads): its placeholders' `waitFrom`. Asked as it is put there, so the wait's end draws nothing again. */
export const WaitFrom = createContext<() => number | undefined>(() => undefined);
/** That wait, for what puts its placeholder on the page later than itself (a turn's work, once it is seen to be near). */
export function useWaitFrom() {
  const ask = useContext(WaitFrom);
  return useState(ask)[0];
}

/** The place an opened tab stands in (OpenedPlace): told of a wait in it, it keeps what it showed until what is returned is called. */
export const OpeningWait = createContext<(() => () => void) | undefined>(undefined);
/** Something drawn here is still waited for (`pending`), so what it stands in is not yet whole. A placeholder says so itself. */
export function useHoldsOpening(pending: boolean) {
  const wait = useContext(OpeningWait);
  useLayoutEffect(() => pending ? wait?.() : undefined, [pending, wait]);
}

/**
 * What a region shows while `Loadable` waits for its data: the region's shape in pale blocks. The box it sits in
 * (the detail panel's window) comes from `className` when the region draws it itself once loaded.
 * `waitFrom` (performance.now()) is when the wait it stands for began, for a placeholder drawn for a wait already under
 * way: its blocks then come in on that wait's time (unseen for its first PLACEHOLDER_WAIT_MS, then slowly), not on their
 * own, so one placeholder taking over from another as the read moves on goes on as the same one.
 */
export function RegionSkeleton({ shape, rows, className, waitFrom, standing }: {
  shape: SkeletonShape; rows?: number; className?: string; waitFrom?: number;
  /** It takes the place of what was held there, so it stands at full at once: a fade from nothing would empty the place. */
  standing?: boolean;
}) {
  const { t } = useTranslation("ui"), inside = useWaitFrom(), began = waitFrom ?? inside;
  useHoldsOpening(true);
  // Taken once, as the blocks are put on the page: their animations start then, so a later redraw must not move it.
  const [at] = useState(() => began === undefined ? undefined
    : { "--placeholder-at": `${Math.round(began + PLACEHOLDER_WAIT_MS - performance.now())}ms` } as CSSProperties);
  // Taken once too: the blocks must not start to fade after they have stood.
  const [stood] = useState(standing);
  return <div role="status" aria-label={t("loading")} aria-busy="true" data-skeleton={shape} data-placeholder-at={at ? "" : undefined} style={at} className={cn(!stood && "animate-placeholder", className)}>
    {(SHAPES[shape] as (rows?: number) => ReactNode)(rows)}
  </div>;
}
