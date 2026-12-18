import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

export function Bar({ className }: { className?: string }) {
  // Placeholder containers own the single fade-in animation; individual bars stay static to avoid per-bar animation work.
  return <span className={cn("block rounded-sm bg-placeholder", className)} />;
}

/** A placeholder that fits the text's own width and follows its line breaks. */
export function PlaceholderText({ children, className }: { children: ReactNode; className?: string }) {
  return <span aria-hidden className={cn("rounded-sm bg-placeholder text-transparent select-none box-decoration-clone", className)}>{children}</span>;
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

/** One row of the modern inbox task list: single-line on wide/compact panes, two-line grid matching RowLines when stacked. */
function InboxListRow({ row, stacked }: { row: number; stacked: boolean }) {
  if (stacked) {
    return (
      <li className="grid min-w-0 grid-cols-[var(--spacing-list-lead)_auto_minmax(0,1fr)] items-center py-(--inbox-sp-1) pr-(--inbox-row-inset)">
        <span className="col-start-2 row-start-1 flex pr-2">
          <Bar className="size-list-icon flex-none rounded-full" />
        </span>
        <div className="col-start-3 row-start-1 flex h-4 min-w-0 items-center gap-2">
          <Bar className="h-3 w-10 flex-none" />
          <Bar className="h-3 w-12 flex-none" />
          <Bar className="ms-auto h-3 w-10 flex-none" />
        </div>
        <div className="col-start-3 row-start-2 mt-1 flex h-5 min-w-0 items-center">
          <Bar className={cn("h-4", length(row))} />
        </div>
      </li>
    );
  }
  return (
    <li className="flex h-(--inbox-list-row-h) items-center gap-(--inbox-sp-1) pr-(--inbox-row-inset) pl-list-lead">
      <Bar className="size-list-icon flex-none rounded-full" />
      <Bar className="h-3 w-(--inbox-id-min) flex-none" />
      <Bar className={cn("h-3.5", length(row))} />
      <Bar className="ms-auto h-3 w-11 flex-none" />
    </li>
  );
}

/** Section heading inside the inbox list: colored-square slot in the mark margin, title + count on the text line. */
function InboxSectionSkeleton({ width, running = false }: { width: string; running?: boolean }) {
  return (
    <div className="relative flex min-h-(--inbox-row-h) items-center gap-(--inbox-sp-2) pr-(--inbox-row-inset) pl-list-text">
      <Bar className="absolute left-list-mark size-2 -translate-x-1/2 rounded-xs" />
      <Bar className={cn("h-3.5", width)} />
      <Bar className="h-3 w-4" />
      {running && (
        <div className="ml-auto flex items-center gap-(--inbox-sp-1)">
          <Bar className="size-(--inbox-mark) rounded-[var(--inbox-r-mark)]" />
          <Bar className="size-(--inbox-mark) rounded-[var(--inbox-r-mark)]" />
        </div>
      )}
    </div>
  );
}

/**
 * The home task list as HomeTaskList lays it out: collapsed In progress heading, expanded Waiting for you section
 * with its day line and borderless rows (single-line or stacked), followed by the Others footer link.
 */
function InboxListFace({ stacked }: { stacked: boolean }) {
  return (
    <div data-inbox-list-skeleton className="flex min-h-0 flex-1 flex-col">
      <div data-inbox-list-scroll className="min-h-0 flex-1 overflow-hidden">
        <section data-inbox-section="doing">
          <InboxSectionSkeleton width="w-14" running />
        </section>
        <section data-inbox-section="review">
          <InboxSectionSkeleton width="w-16" />
          <div data-inbox-day-line className="flex items-center gap-(--inbox-sp-2) pl-list-text">
            <Bar className="h-3 w-10" />
            <Bar className="h-3 w-3.5" />
            <Bar className="ms-auto h-3 w-14" />
          </div>
          <ul className="m-0 list-none p-0">
            {[0, 1, 2, 3].map((row) => (
              <InboxListRow key={row} row={row} stacked={stacked} />
            ))}
          </ul>
        </section>
        <div data-inbox-other-footer>
          <div className="flex h-(--inbox-row-h) items-center">
            <Bar className="h-3.5 w-16" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** An overview widget block matching the right panel / phone details sections (caption, figure or bar, scan rows). */
export function OverviewWidgetFace({ primary }: { primary: boolean }) {
  return (
    <div className="flex flex-col">
      <div data-widget-caption className="flex items-center gap-(--inbox-sp-2)">
        <Bar className="size-(--inbox-list-icon) flex-none rounded-xs" />
        <Bar className={cn("h-3.5", primary ? "w-20" : "w-16")} />
        {primary && <Bar className="ms-auto h-3 w-8" />}
      </div>
      {primary && (
        <div className="mt-(--inbox-sp-2) space-y-(--inbox-sp-2)">
          <Bar className="h-5 w-16" />
          <Bar className="h-(--inbox-sp-1) w-full rounded-full" />
        </div>
      )}
      <div className="mt-(--inbox-sp-2) flex flex-col">
        {[0, 1].map((row) => (
          <div key={row} className="flex h-(--inbox-row-h) items-center gap-(--inbox-sp-2)">
            <Bar className="size-(--inbox-list-icon) flex-none rounded-full" />
            <Bar className={cn("h-3.5", length(row + (primary ? 0 : 2)))} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A row of the list as it stands: the state mark, then on a computer the ID and the title on one line, on a phone the
 * ID, the latest word and the time over the title. The unread dot is left out (most rows have none). On a phone the two
 * lines stand where the row's two lines of text will, which leaves about as much room under the title as over the ID.
 */
function ListRow({ row }: { row: number }) {
  return <div data-skeleton-row className="flex h-7.75 items-center gap-1.5 border-b border-rule pr-2 pl-5.5 narrow:h-12 narrow:items-start narrow:gap-2 narrow:pt-1 narrow:pr-3">
    <Bar className="size-3.5 flex-none narrow:size-4" />
    <div className="flex min-w-0 flex-1 items-center gap-1.5 narrow:flex-col narrow:items-stretch">
      <div className="flex flex-none items-center gap-2 narrow:h-4"><Bar className="h-3 w-10" /><Bar className="hidden h-3.5 flex-1 narrow:block" /><Bar className="hidden h-3.5 w-12 narrow:block" /></div>
      <Bar className={cn("h-3.5 narrow:h-4", length(row))} />
    </div>
  </div>;
}

/** A group's heading: its coloured square and its name (on a computer it sits low, over the rows, and groups stand apart). */
function GroupHead({ first }: { first: boolean }) {
  return <div className={cn("flex h-8 items-end border-b border-rule pb-2 pl-2 narrow:h-11 narrow:items-center narrow:pb-0", !first && "mt-3 narrow:mt-0")}>
    <div className="flex items-center gap-1.5"><Bar className="size-2 rounded-xs" /><Bar className="h-3.5 w-14" /></div>
  </div>;
}

/** A setting's row: its name and hint, and its control at the right, as SettingRow lays them out. */
function SettingLine({ row }: { row: number }) {
  return <div className="flex min-h-13 items-center gap-6 border-t border-line py-2 first:border-t-0 narrow:min-h-14">
    <div className="flex-1 space-y-2"><Bar className={cn("h-4", ["w-28", "w-36", "w-24", "w-32"][row % 4])} /><Bar className={cn("h-3", length(row + 2))} /></div>
    <Bar className="h-8 w-28 flex-none rounded-md" />
  </div>;
}

/**
 * A History row as ReportFeed draws it: its mark on the rail, its head (when, what and who) in a small line, then what
 * it holds (`children`), its words inset from the rail as the row's are. Rows stand one under another with no rule between.
 */
function HistoryRow({ children, words = true }: { children: ReactNode; /** Whether what it holds is inset as words are (a work's box is not). */ words?: boolean }) {
  return <li className="relative pb-1 pl-4">
    <Bar className="absolute top-3.75 -left-1.5 size-2.5 rounded-full" />
    <div className="mt-2.75 flex h-4.5 items-center gap-2 px-4 narrow:px-3"><Bar className="h-3 w-7.5" /><Bar className="h-3 w-6" /><Bar className="h-3 w-20" /></div>
    {words ? <div className="px-4 narrow:px-3">{children}</div> : children}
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
  <div className="mt-2.25 flex h-10 items-center rounded-md bg-work-frame px-4 narrow:px-3"><Bar className="h-3 w-16" /><Bar className="ml-auto size-3" /></div>
</HistoryRow>;

/**
 * A turn's work as it stands (TurnWork): its heading over its columns, a line for each of its agents (`rows`), then the
 * first line of the work under them. Its heights are TurnWork's own, and turnWorkRoom's sum.
 */
function TurnWorkFace({ rows = 2 }: { rows?: number }) {
  return <div className="flex flex-col">
    <div className="flex h-14.5 items-end gap-3 px-4 pb-3 narrow:px-3 @xl:h-10"><div className="flex flex-1 flex-col items-start gap-2 @xl:flex-row @xl:items-center @xl:gap-3"><Bar className="h-3 w-16" /><Bar className="h-3 w-36" /></div><Bar className="h-3 w-24 flex-none" /></div>
    {Array.from({ length: rows }, (_, row) => <div key={row} className="flex h-9.25 items-center gap-2 border-t border-rule px-4 narrow:px-3">
      <Bar className="size-2.5 flex-none rounded-full" /><Bar className="h-3 w-32" /><Bar className="ml-auto h-3 w-20" /></div>)}
    <div className="flex h-10 items-center border-t border-rule px-4 narrow:h-11 narrow:px-3"><Bar className="h-3 w-40" /></div>
  </div>;
}
/** The same room with nothing drawn in it, inside an @container as wide. */
export const turnWorkRoom = (rows: number) => ({ className: "h-[calc(var(--room)+135px)] @xl:h-[calc(var(--room)+117px)] narrow:h-[calc(var(--room)+139px)]",
  style: { "--room": `${(rows - 1) * 37}px` } as CSSProperties });

/** How tall a turn's work stands while it is one line: embedded in its result card, or standalone for a resultless turn. */
export const workLineRoom = (embedded: boolean) => embedded ? "h-10 narrow:h-13" : "h-10 narrow:h-11";
/** A turn's work that is one line until it is opened. */
const TurnWorkLine = ({ embedded = false }: { embedded?: boolean }) => (
  <div className={cn("flex items-center", embedded ? "px-0" : "px-(--history-inset)", workLineRoom(embedded))}>
    <Bar className="h-3 w-20" />
    <Bar className="ml-auto size-2.5" />
  </div>
);

/** Shared analysis layout classes so the live views and their loading placeholders keep the same tracks and spacing. */
export const ANALYSIS_LEADS = "grid grid-cols-4 gap-x-6 narrow:grid-cols-2 narrow:gap-x-3 [&>*:nth-child(n+3)]:narrow:mt-5";
export const ANALYSIS_CHART_HEAD = "mt-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 narrow:mt-10";
export const ANALYSIS_GRID = "grid grid-cols-[minmax(15rem,calc(25%_-_18px))_minmax(0,1fr)] gap-x-6 @max-5xl:grid-cols-[minmax(15rem,calc(33.333%_-_16px))_minmax(0,1fr)] narrow:block";
export const ANALYSIS_ROW = "border-t border-rule py-6 narrow:py-5";

/**
 * Coarse analysis placeholder: four lead metric blocks (two by two on mobile), the chart header row, and rows showing
 * where each heading and chart sits without individual bars or calendar cells.
 */
function AnalysisFace({ charts, calendar = false, changeStrip = false, firstAxis = true }: {
  charts: readonly (readonly [string, string])[];
  calendar?: boolean;
  changeStrip?: boolean;
  firstAxis?: boolean;
}) {
  return <div>
    <div className={ANALYSIS_LEADS}>
      {[0, 1, 2, 3].map(at => <div key={at} className="min-w-0">
        <div className="flex h-5 items-center"><Bar className="h-3.5 w-20" /></div>
        <div className="mt-1 flex h-11 items-center narrow:h-8.5"><Bar className="h-7 w-24 narrow:h-5.5 narrow:w-18" /></div>
        <div className="mt-2 flex h-4 items-center"><Bar className="h-2.5 w-28 narrow:w-20" /></div>
      </div>)}
    </div>
    <div className={ANALYSIS_CHART_HEAD}>
      <Bar className="h-3.5 w-16" />
      <Bar className="h-7 w-40 rounded-md" />
    </div>
    {charts.map(([wide, phone], row) => <div key={row} className={cn(ANALYSIS_GRID, ANALYSIS_ROW, row === 0 && "border-t-0")}>
      <div className="col-start-1 min-w-0">
        <div className="flex h-5 items-center"><Bar className="h-3.5 w-24" /></div>
        <div className="mt-1 flex h-7 items-center"><Bar className="h-5 w-16" /></div>
        {row < 2 && <div className="mt-3 space-y-2">
          <Bar className="h-3 w-36 max-w-4/5" />
          <Bar className="h-3 w-28 max-w-3/5" />
        </div>}
        {calendar && row === 0 && <Bar className="mt-6 h-28 w-44 max-w-full rounded-md narrow:mt-4 narrow:h-24" />}
      </div>
      <div className={cn("col-start-2 min-w-0 narrow:mt-3", row === 0 && firstAxis && "pb-6")}>
        {changeStrip && row === 0 && <div className="mb-2 flex h-9 items-center"><Bar className="h-3 w-36" /></div>}
        <div className="pt-4 narrow:pt-4.5">
          <Bar className={cn("w-full rounded-md", wide, phone)} />
        </div>
      </div>
    </div>)}
  </div>;
}

/** A list over the analysis: its title and days, its columns' names, then its rows (ID, title, day, value). */
function AnalysisListRow({ row }: { row: number }) {
  return <div className="grid h-8.75 grid-cols-[44px_minmax(0,1fr)_48px_minmax(64px,auto)] items-center gap-x-3 border-b border-rule">
    <Bar className="h-3 w-9" /><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3 w-8" /><Bar className="ms-auto h-3.5 w-14" />
  </div>;
}

/** The shape of each region that waits for data, as it will stand once drawn; not every element, only where the blocks go. */
const SHAPES = {
  // The analysis of tasks, and of the AI's use: the same top, their own charts.
  analysisTasks: () => <AnalysisFace calendar changeStrip charts={[["h-76", "narrow:h-32"], ["h-30", "narrow:h-22"], ["h-30", "narrow:h-22"], ["h-30", "narrow:h-22"]]} />,
  analysisUsage: () => <AnalysisFace charts={[["h-22", "narrow:h-18"], ["h-56", "narrow:h-22"], ["h-20", "narrow:h-16"], ["h-30", "narrow:h-24"]]} />,
  // The tasks behind a number: its days, its title, then its rows under their column names.
  analysisList: () => <div className="mt-1">
    <Bar className="h-6 w-48" /><Bar className="mt-2 h-3 w-32" />
    <div className="mt-4 flex h-7 items-center gap-3 border-b border-rule"><Bar className="h-2.5 w-9" /><Bar className="ms-auto h-2.5 w-20" /></div>
    {[0, 1, 2, 3, 4, 5, 6, 7].map(row => <AnalysisListRow key={row} row={row} />)}
  </div>,
  // More rows of such a list coming (its next page).
  analysisRows: () => <div>{[0, 1].map(row => <AnalysisListRow key={row} row={row} />)}</div>,
  // The share card: its date, lead number and smaller values, within the preview's aspect ratio.
  analysisCard: () => <div className="flex h-full flex-col justify-between p-1">
    <Bar className="h-2.5 w-2/5" />
    <Bar className="h-1/4 w-2/5 rounded-md" />
    <div className="grid grid-cols-3 gap-3 border-t border-rule pt-2.5">
      {LENGTHS.slice(0, 3).map((width, index) => <div key={width} className="space-y-1.5">
        <Bar className={cn("h-2", width)} />
        <Bar className={cn("h-3", length(index + 2))} />
      </div>)}
    </div>
  </div>,
  // Automations: group headings and names alongside the schedule.
  automations: () => <div className="relative min-h-75 flex-1 basis-0 overflow-hidden narrow:min-h-67.5">
    <div className="flex h-7.5 border-b border-rule narrow:hidden"><div className="w-90 border-r border-rule max-[900px]:w-82.5" /></div>
    {[2, 5, 3].map((count, group) => <div key={group}>
      <GroupHead first={group === 0} />
      {Array.from({ length: count }, (_, at) => <div key={at} className="flex">
        <div className="w-90 flex-none border-r border-rule max-[900px]:w-82.5 narrow:w-full narrow:border-r-0"><ListRow row={group + at} /></div>
        <div className="flex flex-1 items-center justify-end border-b border-rule pr-12 narrow:hidden"><Bar className={cn("h-0.5", length(group * 2 + at + 1))} /></div>
      </div>)}
    </div>)}
  </div>,
  // The app bar's project name.
  title: () => <Bar className="h-5 w-32 narrow:w-24" />,
  // The inbox home task list: desktop single-line rows and narrow/phone stacked two-line rows.
  inboxList: () => <InboxListFace stacked={false} />,
  inboxListStacked: () => <InboxListFace stacked />,
  // Overview panel widget blocks (desktop right panel and phone inline details).
  overviewPrimary: () => <OverviewWidgetFace primary />,
  overviewSecondary: () => <OverviewWidgetFace primary={false} />,
  // Desktop detail column before a URL-addressed task is known: 44px tab bar, reader header row, title, then reports.
  reader: () => <>
    <div data-inbox-tabbar className="flex flex-none items-center">
      <div className="flex h-(--inbox-ctrl-h) items-center gap-(--inbox-sp-1) px-(--inbox-sp-2)">
        <Bar className="size-(--inbox-list-icon) flex-none rounded-xs" />
        <Bar className="h-3.5 w-10" />
      </div>
    </div>
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex-none border-b border-rule px-(--inbox-pad-read) pt-(--inbox-sp-2) pb-(--inbox-sp-3)">
        <div className="flex h-head items-center gap-2">
          <Bar className="h-3.5 w-12" />
          <Bar className="size-4 rounded-xs" />
          <div className="ml-auto flex items-center gap-2">
            <Bar className="size-4 rounded-xs" />
            <Bar className="size-4 rounded-xs" />
            <Bar className="ml-2 size-4 rounded-xs" />
          </div>
        </div>
        <div className="mt-2 pr-8"><Bar className="h-5.5 w-3/5" /></div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden px-(--inbox-pad-read) py-2">{SHAPES.reports()}</div>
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
  // Phone bottom sheet before a URL-addressed task is known: grip, 44px header (+1px hairline), title, 44px unified tab strip, reports.
  sheetReader: () => <>
    <div className="flex h-3 flex-none items-end justify-center">
      <Bar className="h-1 w-9 rounded-sm" />
    </div>
    <div className="flex-none border-b border-transparent px-3">
      <div className="flex min-h-11 items-center gap-2">
        <Bar className="h-3.5 w-12" />
        <Bar className="size-4 rounded-xs" />
        <div className="ml-auto flex items-center gap-3">
          <Bar className="size-4 rounded-xs" />
          <Bar className="size-4 rounded-xs" />
          <Bar className="size-4 rounded-xs" />
          <Bar className="size-4 rounded-xs" />
        </div>
      </div>
    </div>
    <div className="flex-none px-3">
      <div className="mb-1 flex h-[calc(var(--app-text-lg)*var(--app-text-lg--line-height))] items-center">
        <Bar className="h-5 w-4/5" />
      </div>
      <div data-phone-nav>
        <div className="flex min-h-(--inbox-bar-h) items-center gap-(--inbox-sp-2)">
          <div className="flex h-(--inbox-sp-8) items-center gap-(--inbox-sp-1) px-(--inbox-sp-2)">
            <Bar className="size-(--inbox-list-icon) flex-none rounded-xs" />
            <Bar className="h-3.5 w-8" />
          </div>
          <div className="flex h-(--inbox-sp-8) items-center gap-(--inbox-sp-1) px-(--inbox-sp-2)">
            <Bar className="size-(--inbox-list-icon) flex-none rounded-xs" />
            <Bar className="h-3.5 w-8" />
          </div>
          <Bar className="ms-auto h-3 w-16" />
        </div>
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-hidden px-3 py-2">{SHAPES.reports()}</div>
  </>,
  // A task's History along its rail: the latest report open, a turn's work folded, then quiet rows.
  reports: () => <ol className="m-0 ml-2 flex list-none flex-col border-l border-rule p-0 pt-4">
    <ReportRow /><WorkRow /><QuietRow row={1} /><QuietRow row={3} />
  </ol>,
  // Only the unread History range, below the latest report or at the end of the pages already read: a turn's end, its work and what was asked.
  reportLines: () => <ol className="m-0 ml-2 flex list-none flex-col border-l border-rule p-0">
    <QuietRow row={0} /><WorkRow /><QuietRow row={1} /><QuietRow row={2} />
  </ol>,
  // A turn's work being read, with as many rows as it lists; and one that is a line until it is opened.
  turnWork: (rows = 2) => <TurnWorkFace rows={rows} />,
  turnWorkLine: () => <TurnWorkLine />,
  embeddedWorkLine: () => <TurnWorkLine embedded />,
  // The Task's figures on its Stats page: scope toggle, totals, token breakdown box, then models a row each.
  stats: () => <div className="pt-1"><Bar className="h-8 w-56 rounded-md" />
    <div className="mt-4 flex gap-x-10">{[0, 1].map(each => <div key={each}><Bar className="h-3 w-14" /><Bar className="mt-2 h-8 w-36" /></div>)}</div>
    <Bar className="mt-2.5 h-3 w-16" />
    <div className="mt-5 rounded-lg border border-rule bg-well px-3.5 py-3">
      <Bar className="h-3.5 w-24" />
      <Bar className="mt-2.5 h-1.5 w-full rounded-full" />
      <div className="mt-2.5 flex flex-col gap-1.5">{[0, 1, 2, 3].map(part => <div key={part} className="flex items-center gap-2"><Bar className="size-2 flex-none rounded-xs" /><Bar className="h-3 w-24" /><Bar className="ms-auto h-3 w-16" /></div>)}</div>
    </div>
    <Bar className="mt-6 mb-2 h-3.5 w-28" />
    {[0, 1, 2].map(row => <div key={row} className={cn("py-3 pe-6", row && "border-t border-rule")}><div className="flex h-5 items-center gap-3"><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3.5 w-14 flex-none" /></div>
      <div className="mt-1.5 flex h-4 items-center"><Bar className="h-3 w-24" /><Bar className="ms-auto h-3 w-12" /></div><Bar className="mt-2.5 h-0.5 w-full rounded-full" /></div>)}</div>,
  // The Task's checklist on its Context page: a line for each check, its mark then its words.
  // Its folder's line, then its checks' lines at their own heights.
  checklist: () => <div className="border-y border-rule py-1"><div className="flex h-9 items-center narrow:h-11"><Bar className="h-3.5 w-28" /></div>
    {[0, 1, 2].map(row => <div key={row} className="flex h-8 items-center gap-2 pl-3 narrow:h-11"><Bar className="size-4 flex-none rounded-full" /><Bar className={cn("h-3.5", length(row))} /></div>)}</div>,
  // A branch's rows coming in the task tree's panel (FamilyTree's FamilyRow): its state icon, ID and title, past where a fold mark stands.
  familyRows: (rows = 1) => <div>{Array.from({ length: rows }, (_, row) => <div key={row} data-skeleton-row className="my-0.5 flex h-7.5 items-center gap-2 pl-7.5 narrow:h-10 narrow:pl-10.5">
    <Bar className="size-4 flex-none" /><Bar className="h-3 w-9 flex-none" /><Bar className={cn("h-3.5", length(row))} /></div>)}</div>,
  // More rows of the list coming (a page scrolled to), in the title column.
  rows: (rows = 2) => <div className="flex flex-col">{Array.from({ length: rows }, (_, row) => <ListRow key={row} row={row} />)}</div>,
  // A Run's steps in their box: a line each, its mark then what it ran (RunSteps' StepList).
  runSteps: () => <div className="space-y-2 rounded-md border border-line bg-well px-2.5 py-2.5">
    {[0, 1, 2].map(row => <div key={row} className="flex items-center gap-1.5"><Bar className="size-2.5 flex-none rounded-full" /><Bar className={cn("h-3", length(row + 1))} /></div>)}
  </div>,
  // What one step ran and got back, in its own box (RunSteps' StepRow).
  runStep: () => <div className="space-y-2 rounded-sm border border-line bg-bg px-2.5 py-2.5">
    {[0, 1, 2].map(row => <Bar key={row} className={cn("h-3", length(row))} />)}
  </div>,
  // A list of settings (General, Notifications, Advanced options): rows of a name over its hint, the control at the right.
  settingRows: (rows = 4) => <div>{Array.from({ length: rows }, (_, row) => <SettingLine key={row} row={row} />)}</div>,
  // AI: the two stacks in their boxes (a title, what it does, an add button), then the agents' heading and one agent.
  settingsAi: () => <div className="space-y-6">
    {[0, 1].map(box => <div key={box} className="rounded-lg border border-line">
      <div className="space-y-2.5 px-5 pt-5 pb-4"><Bar className="h-4.5 w-40" /><Bar className={cn("h-3.5", length(box + 1))} /></div>
      <div className="border-t border-line px-5 py-4"><Bar className="h-8 w-36 rounded-md" /></div>
    </div>)}
    <div className="space-y-2.5"><Bar className="h-4.5 w-44" /><Bar className="h-3.5 w-2/3" /></div>
    <div className="flex h-17 items-center gap-3 rounded-lg border border-line px-5"><Bar className="h-4 w-20" /><Bar className="h-3.5 w-24" /><Bar className="ms-auto h-6 w-11 rounded-full" /></div>
  </div>,
  // The offered skills, as setup and Settings list them: what it changes, how, its name; its action at the right.
  skills: () => <div>{[0, 1, 2].map(row => <div key={row} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 border-b border-line py-5 last:border-b-0 narrow:grid-cols-1">
    <div className="space-y-2.5"><Bar className={cn("h-4.5", ["w-56", "w-48", "w-64"][row])} /><Bar className="h-3.5 w-full" /><Bar className={cn("h-3.5", length(row))} /><Bar className="h-3 w-32" /></div>
    <Bar className="h-9 w-24 rounded-md narrow:hidden" />
  </div>)}</div>,
  // Settings' Resources (HostTab): whether the PC keeps up and what it is, its numbers in small frames (three across, two
  // where the page is narrow; the last widens over what its row leaves), then what is heavy now and when it was tight before.
  host: () => <div>
    <Bar className="mt-1 h-5 w-24" /><Bar className="mt-2.5 mb-3 h-3 w-64 max-w-full" />
    <div className="@container/host-tiles"><div className="grid grid-cols-3 gap-2 @max-[36rem]/host-tiles:grid-cols-2">
      {[0, 1, 2, 3].map(tile => <div key={tile} className={cn("h-32 space-y-2.5 rounded-lg border border-line px-3 pt-3", tile === 3 && "col-span-3 @max-[36rem]/host-tiles:col-span-1")}>
        <Bar className="h-3 w-12" /><Bar className="h-6 w-20" /><Bar className="h-1.5 w-full" /></div>)}
    </div></div>
    <Bar className="mt-8 mb-3 h-4 w-28" />
    {[0, 1].map(row => <div key={row} className="flex h-13 items-center gap-6 border-t border-line"><Bar className={cn("h-3.5", length(row))} /><Bar className="ms-auto h-3.5 w-10" /></div>)}
    <Bar className="mt-8 mb-3 h-4 w-28" />
    <div className="flex h-13 items-center border-t border-line"><Bar className="h-3.5 w-3/4" /></div>
  </div>,
  // A written body (a request's text).
  // A picture not yet read: one block about as tall as a screenshot is shown, so what follows it moves little when it comes.
  picture: () => <Bar className="h-72 w-full rounded-md" />,
  text: () => <div className="space-y-2.5"><Bar className="h-4 w-full" /><Bar className="h-4 w-11/12" /><Bar className="h-4 w-4/6" /></div>,
};

export type SkeletonShape = keyof typeof SHAPES;

/** How long a wait goes unseen: a read that ends sooner shows no placeholder at all. */
export const PLACEHOLDER_WAIT_MS = 150;

/** The wait that what is put on the page now is the rest of, where one is under way (a feed's first reads): its placeholders' `waitFrom`. Asked as it is put there, so the wait's end draws nothing again. */
export const WaitFrom = createContext<() => number | undefined>(() => undefined);
/** That wait, for what puts its placeholder on the page later than itself (a turn's work, once it is seen to be near). */
export function useWaitFrom() {
  const ask = useContext(WaitFrom);
  return useState(ask)[0];
}

/**
 * What a region shows while `Loadable` waits for its data: the region's shape in pale blocks. The box it sits in
 * (the detail panel's window) comes from `className` when the region draws it itself once loaded.
 * `waitFrom` (performance.now()) is when the wait it stands for began, for a placeholder drawn for a wait already under
 * way: its blocks then come in on that wait's time (unseen for its first PLACEHOLDER_WAIT_MS, then slowly), not on their
 * own, so one placeholder taking over from another as the read moves on goes on as the same one.
 */
export function RegionSkeleton({ shape, rows, className, waitFrom }: { shape: SkeletonShape; rows?: number; className?: string; waitFrom?: number }) {
  const { t } = useTranslation("ui"), inside = useWaitFrom(), began = waitFrom ?? inside;
  // Taken once, as the blocks are put on the page: their animations start then, so a later redraw must not move it.
  const [at] = useState(() => began === undefined ? undefined
    : { "--placeholder-at": `${Math.round(began + PLACEHOLDER_WAIT_MS - performance.now())}ms` } as CSSProperties);
  return <div role="status" aria-label={t("loading")} aria-busy="true" data-skeleton={shape} data-placeholder-at={at ? "" : undefined} style={at} className={cn("animate-placeholder", className)}>
    {(SHAPES[shape] as (rows?: number) => ReactNode)(rows)}
  </div>;
}
