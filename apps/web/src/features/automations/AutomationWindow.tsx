import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { ChangeReasonDialog } from "@/components/settings/ChangeReasonDialog";
import { ChangeReasonField, changeReasonText } from "@/components/settings/ChangeReasonField";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { HeadLine, HeadLined } from "@/components/ui/head-line";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { NativeSelect } from "@/components/ui/native-select";
import { DisclosureBody, DisclosureChevron, DisclosureRow, InlineDisclosureMark, OpeningBody, useOpening } from "@/components/ui/disclosure";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { TaskId } from "@/components/ui/task-id";
import { Tag } from "@/components/ui/tag";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { OpenedPlace, useOpeningState } from "@/components/ui/opened-place";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { inlineNodes, nodeWords } from "@/domain/markdown";
import { groupOf } from "@/domain/automations";
import { useStayWhileSending } from "@/lib/close-on-back";
import { useGivenUp } from "@/lib/line-room";
import { DeskTabsContext } from "@/features/inbox/desk-tabs";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { syncScrolled, watchScrollEdge } from "@/lib/scroll-edge";
import { useProjects } from "@/data/queries";
import { useSendDisabled } from "@/data/send-wait";
import { useNow } from "@/state/clock";
import { formatCalendarDate, formatClock, formatLogTime } from "@/domain/time";
import { closeAutomationRun, closeReaderStep } from "@/state/history-step";
import { readerOpenedByPress, useViewStore } from "@/state/view-store";
import { openSettings } from "@/state/dialog-store";
import { readerBox, type ReaderMode } from "@/features/reader/Reader";
import { FrameButtons, ListPager, readerHeadBox } from "@/features/reader/ReaderHeader";
import { matchesAutomation } from "./filters";
import { revealAutomationGroup, startsText, useAutomationFacts, useAutomationListLayout } from "./list";
import { useListNavigation } from "@/features/tree/list-navigation";
import { automationAttention, failureRecovery } from "./attention";
import { keepFocusInside, StandingGrip, useSheetControl } from "@/features/reader/TaskSheet";
import { COLUMN } from "@/features/reader/reading-column";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { useAutomationAct, useAutomationBusy, useAutomationRunResults, useAutomationVersions, useReadResults, useResultChoice, useShownAutomation, useUpcoming, useVersionFiles } from "./data";
import { clearFocusBeforeOn, useFocusBeforeOn } from "./open";
import { followTask } from "@/features/coordinator/follow-task";
import { openAutomationCalendar } from "@/features/inbox/state";
import { DestinationRows } from "./Destinations";
import { approvalChoices, type AutomationApprovalSettingInput } from "./approval-data";
import { problemText } from "@/features/forms/problem-text";
import { tokenText } from "@/domain/tokens";
import { DeleteAutomationDialog } from "./DeleteAutomationDialog";
import { Sender } from "./SignalSender";
import { TryDialog } from "./TryDialog";
import { Fact, IntentLine } from "./RunParts";
import { automationPanes, automationResults, type AutomationPane, type AutomationView } from "./place";
import { localDay, type Result, type ResultFilter } from "./results";
import { InsertAutomation, RunSteps } from "./RunMarks";
import { RunPages, RunWaiting } from "./RunPage";
import { isResultOf, useOpenAutomation } from "./opened";
import { ResultFilters, resultView, RunResults } from "./RunResults";
import { missingDestination, type Automation, type Doc, type Version } from "./shape";
import { aiName, aiPills, limitItems, nextText, programFailed, reasonText, statsDurationText, whenNotes, whenText, changesTexts } from "./words";
import { ReaderTitle } from "@/features/reader/ReaderTitle";
import { UnifiedFileDiff } from "@/features/reader/diff/DiffPages";
import { DiffPieces } from "@/features/reader/diff/DiffPieces";
import { buildFilesPatch } from "@/features/reader/diff/text-diff";
import { readDiff } from "@/features/reader/diff/diff-files";
import { ReaderCardFrame } from "@/features/reader/ReaderCardFrame";
import { SourceCode } from "@/features/reader/CodeBlock";
import { wordChanges } from "@/features/reader/diff/word-changes";
import { AutomationMark, AutomationScopeTile } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { SettingChoice, SettingLine, SettingLines } from "./SettingChoice";
import { useKeptReading, usePlacesReading, useViewerScroll, ViewerReadingScope } from "@/features/reader/viewer/reading";
import { useStickyHeads } from "@/features/reader/sticky-heads";
import { AutomationChanges } from "./AutomationChanges";
import { FilesPane } from "./FilesPane";
import { HEAD_ROW, ENTRY_ROW } from "@/components/ui/reading";
import { ringAsked } from "@/lib/asked-ring";
import { measureScrollGutter } from "@/lib/scroll-gutter";

/** The place of an automation's page a reader is in: one of its runs, or its results and what stands beside them. */
const placeOf = (id: string, { run }: AutomationView) => run === undefined ? id : `${id}/${run}`;

/**
 * `tab`: what the tab it stands in shows of it. `headed`: with the window's own head. `gear`: the way on to all the
 * automations, among the marks of a tab.
 */
export function AutomationWindow({ id, mode, tab, gear, onDeleted }: {
  id: string; mode: ReaderMode;
  tab?: { view: AutomationView; show: (view: AutomationView) => void; headed?: boolean };
  gear?: ReactNode;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation("automations");
  const opened = useViewStore(state => state.automation);
  const inTab = tab !== undefined, view = tab?.view ?? opened ?? automationResults;
  const show = tab?.show ?? useViewStore.getState().setAutomationView;
  const { automation, read } = useShownAutomation(id);
  // Read beside it, not after it, so the results stand whole one read sooner.
  useAutomationRunResults(view.pane === "log" ? id : null);
  const sheet = useSheetControl();
  const layout = useAutomationListLayout(), listed = useListNavigation();
  // Beside a list that draws this automation, the pager follows it; the results tab does.
  const navigation = listed.ids.includes(id) ? listed : layout.navigation;
  // The head is drawn from its row in the list until the automation is read.
  const known = automation ?? layout.automations?.find(each => each.id === id);
  const header = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Each place it goes between is read apart; the box they share goes on to the next one's as that is shown.
  const places = usePlacesReading(), [place, setPlace] = useState(() => placeOf(id, view));
  const goOn = (to: string) => { if (to === place) return; if (content.current) content.current.scrollTop = 0; setPlace(to); };
  const scrollOf = useMemo(() => { const at = places(place); return { initial: at.read(), note: at.note }; }, [places, place]);
  const scroller = useComposedRefs<HTMLDivElement>(content, useViewerScroll(scrollOf), measureScrollGutter);
  useEffect(() => {
    const area = content.current;
    const headerEl = header.current;
    if (!area || !headerEl) return;
    syncScrolled(headerEl, area.scrollTop);
    return watchScrollEdge(area, headerEl);
  }, [id, view.pane, view.run]);
  useStickyHeads(content);
  const group = automation ? groupOf(automation) : null;
  const beside = inTab && !tab.headed, browsing = !beside;
  useLayoutEffect(() => { if (group && browsing) revealAutomationGroup(group); }, [id, group, browsing]);
  const onResults = inTab ? () => show(automationResults) : closeAutomationRun;
  const waiting = view.run !== undefined ? <RunWaiting automation={known} number={view.run} onResults={onResults} /> : <PageWaiting titled={!beside} />;
  return <aside aria-label={t("window.label", { id })} data-reader-mode={mode} data-window="" data-automation-window={id}
    onKeyDown={sheet?.whole ? event => keepFocusInside(event, event.currentTarget) : undefined}
    className={cn("pane-side", inTab ? "flex min-h-0 flex-1 flex-col text-ink" : readerBox(mode))}>
    {!inTab && <StandingGrip />}
    {/* Beside a task, its name heads the page and its number stands with the status. */}
    {!beside && <header ref={header} {...(!inTab ? sheet?.grip : undefined)} className={`${readerHeadBox(mode)} @container/reader border-transparent data-scrolled:border-line`}>
      <div className={`-mr-3 flex min-w-0 items-center overflow-x-clip pr-3 text-xs text-muted ${HEAD_MARK_GAP}`}>
        <span data-automation-id className={`flex min-w-0 flex-1 items-center gap-1.5 font-medium text-ink tabular-nums ${HEAD_ROW}`}>
          <AutomationNumber id={id} automation={known} />
        </span>
        {(view.run !== undefined || navigation.ids.includes(id)) && <span className={`flex flex-none items-center ${HEAD_MARK_GAP} ${HEAD_ROW}`}>
          {view.run !== undefined ? <RunSteps id={id} run={view.run} show={show} />
            : <ListPager id={id} navigation={navigation} labels={{ previous: t("window.previous"), next: t("window.next") }} />}
        </span>}
        {!inTab && <FrameButtons />}
      </div>
    </header>}
    <HeadLined column={COLUMN.body} marks={beside && <>
      {view.run !== undefined && <><RunSteps id={id} run={view.run} show={show} /><InsertAutomation id={id} name={known?.name} /></>}{gear}
    </>}>
    <div ref={scroller} data-automation-content data-reader-content data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-0 pb-(--foot-gap) scroll-gutter [overflow-wrap:anywhere]">
      {/* The head goes on at once, and its pager with it; what is read stays the former's until the next is whole. */}
      <OpenedPlace id={id} within="automation" waiting={waiting} onShown={() => goOn(placeOf(id, view))}>
        {automation ? <Opened key={automation.id} automation={automation} view={view} show={show} places={places} onShown={goOn} inTab={beside}
          onResults={onResults} onDeleted={onDeleted} />
          : read.error ? <ReadFailure size="region" what={t("window.failed", { id })} error={read.error} retry={() => read.refetch()} />
          : waiting}
      </OpenedPlace>
        <SheetScrollRoom />
    </div>
    </HeadLined>
  </aside>;
}

/** The band an automation's name, its standing and its tabs stand in. */
const TITLE_BAND = cn("mb-3 border-b border-line pb-1", COLUMN.title);

/** An automation's page while it is read, laid out as it will stand. */
function PageWaiting({ titled }: { titled: boolean }) {
  return <>
    <div className={TITLE_BAND}><RegionSkeleton shape="automationHead" rows={titled ? 1 : 0} /></div>
    <div className={COLUMN.body}><RegionSkeleton shape="automationRuns" /></div>
  </>;
}

/** Whose automation it is, its number, and the way to put it in a message. */
function AutomationNumber({ id, automation }: { id: string; automation: Pick<Automation, "name" | "project"> | null | undefined }) {
  return <>
    {automation && <AutomationScopeTile project={automation.project} />}
    <div className={`flex flex-none items-center gap-0.5 narrow:gap-0 ${HEAD_ROW}`}>
      <TaskId id={id} />
      <InsertAutomation id={id} name={automation?.name} />
    </div>
  </>;
}

function Opened({ automation, view, show, places, onShown, inTab, onResults, onDeleted }: {
  automation: Automation; view: AutomationView; show: (view: AutomationView) => void; inTab: boolean;
  /** Where each of its places was read, and told which of them is on screen now. */
  places: ReturnType<typeof usePlacesReading>; onShown: (place: string) => void;
  /** From a run to all the results. */
  onResults: () => void; onDeleted?: () => void;
}) {
  const { pane, run } = view;
  const setPane = (next: AutomationPane) => show({ pane: next });
  const [trying, setTrying] = useState(false);
  /** The version a press asked to turn on; each press is an object of its own, so pressing again is answered again. */
  const [reading, setReading] = useState<{ digest: string } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const place = placeOf(automation.id, view), scope = useMemo(() => places(place), [places, place]);
  const { frame, onRow } = useRunFocus(run);
  const pressed = useViewStore(readerOpenedByPress);
  const focusBeforeOn = useFocusBeforeOn(state => state === automation.id);
  const shown = useOpeningState() === "shown";
  // Opened to turn it on, the band takes the focus instead.
  useEffect(() => { if (!inTab && pressed && shown && !focusBeforeOn && !reading) title.current?.focus({ preventScroll: true }); },
    [automation.id, pressed, inTab, shown, focusBeforeOn, reading]);
  const read = () => {
    setPane("about");
    useFocusBeforeOn.setState(automation.id, true);
  };
  useEffect(() => {
    if (!focusBeforeOn) return;
    if (pane !== "about") {
      setPane("about");
      return;
    }
    setReading({ digest: automation.latest.digest });
    clearFocusBeforeOn();
  }, [focusBeforeOn, pane, automation.latest.digest]);
  // Never on, or off with a new version waiting: what turning on would do is said before it is asked for.
  const draft = !automation.everEnabled && !automation.enabled && !automation.disabledReason;
  const standing = draft || !automation.enabled && automation.awaitingEnable;
  const asked = reading?.digest === automation.latest.digest && (missingDestination(automation.latest) || automation.needsBeforeEnable) ? reading : null;
  const beforeOn = standing || asked !== null;
  // Each press that asks to turn it on brings the band into sight, ringed, with the focus on what turning on waits for:
  // a destination to enter, else the button. It stands here, not in the band, so coming back to the tab is no press.
  useEffect(() => {
    if (!asked || !shown) return;
    // After a dialog that led here has given its focus back.
    const frame = requestAnimationFrame(() => {
      const band = body.current?.querySelector<HTMLElement>('[data-automation-band="before-on"]');
      if (!band) return;
      const missing = band.querySelector("[data-automation-destination-missing]")?.closest("[data-automation-destination]");
      const next = missing?.querySelector<HTMLElement>("[data-automation-destination-edit]") ?? band.querySelector<HTMLElement>("[data-automation-band-act]");
      band.scrollIntoView?.({ block: "nearest" });
      next?.focus({ preventScroll: true });
      next?.scrollIntoView?.({ block: "nearest" });
      ringAsked(band);
    });
    return () => cancelAnimationFrame(frame);
  }, [asked, shown]);
  const attention = automationAttention(automation), failedRun = attention && "run" in attention ? attention.run : undefined;
  const failedBand = attention?.band && <FailedBand automation={automation} attention={attention}
    onRead={failedRun?.run ? () => show({ pane: "log", run: failedRun.run! }) : pane === "log" ? undefined : () => setPane("log")} />;
  const awaitingBand = !beforeOn && automation.awaitingEnable && automation.live && <AwaitingBand automation={automation} live={automation.live} onRead={read} />;
  return <div ref={frame}><OpenedPlace id={place} within={automation.id} onShown={() => { onShown(place); onRow(); }}><ViewerReadingScope value={scope}>
    {run !== undefined ? <RunPages automation={automation} number={run} show={show} onResults={onResults} /> : <>
      <div data-head-title className={cn("relative", TITLE_BAND)}>
        {/* A tab without a bar over it is a phone's, whose sheet is headed by the name already. */}
        <HeadLine className={inTab ? "hidden" : undefined}><ReaderTitle id={automation.id} title={automation.name} titleRef={title} /></HeadLine>
        <Standing automation={automation} numbered={inTab} draft={draft} onRead={read} banded={beforeOn || !!automation.live} />
        <PaneTabs pane={pane} setPane={setPane} />
      </div>
      <div ref={body} className={COLUMN.body}><OpenedPlace id={pane} within={automation.id}><div>
        {pane === "log" ? <>
          {failedBand}
          {awaitingBand}
          <LogPane automation={automation} onOpen={result => show(resultView(result))} onTry={() => setTrying(true)}
            onTurnOn={beforeOn ? read : undefined} />
        </>
          : pane === "code" ? <CodePane key={automation.id} automation={automation} />
          : pane === "files" ? <FilesPane automation={automation} />
          : pane === "changes" ? <AutomationChanges automation={automation.id} /> : <>
          {failedBand}
          {beforeOn ? <BeforeOnBand automation={automation} onTry={() => setTrying(true)} onBack={asked && !standing ? () => setReading(null) : undefined} />
            : awaitingBand}
          <AboutPane automation={automation} destinationsAbove={beforeOn && missingDestination(automation.latest)}
            onDeleted={onDeleted} />
        </>}
      </div></OpenedPlace></div>
      {trying && <TryDialog key={automation.latest.digest} automation={automation} onClose={() => setTrying(false)}
        onSettings={() => { setTrying(false); read(); }}
        onTried={() => { setTrying(false); setPane("log"); }} />}
    </>}
  </ViewerReadingScope></OpenedPlace></div>;
}

/** As a run opens over the results the focus goes to its title, and as they come back to the row it was opened from. */
function useRunFocus(run: number | undefined) {
  const frame = useRef<HTMLDivElement>(null), before = useRef(run);
  const onRow = () => {
    const was = before.current;
    before.current = run;
    // A step from run to run keeps the focus on its button.
    if (was === run || was !== undefined && run !== undefined) return;
    frame.current?.querySelector<HTMLElement>(run !== undefined ? "[data-reader-title]" : `[data-automation-run$=":${was}"] [data-result-open]`)?.focus({ preventScroll: true });
  };
  return { frame, onRow };
}

/**
 * When it starts and whether it is on, in one line under its name whichever pane is read, so the tabs under it stand still
 * from one automation to the next. The next run and the switch keep their places where the rest is cut.
 * `banded`: a band of the first tab says a new version waits. No tag says it again, on any tab: one that came and went
 * with the tabs would move them. `numbered`: no head above says its number.
 */
function Standing({ automation, numbered, draft, banded, onRead }: {
  automation: Automation; numbered: boolean; draft: boolean; banded: boolean; onRead: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const { when, limits } = (automation.live ?? automation.latest).facts;
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const starts = whenText(t, when, limits.timezone);
  const awaiting = !draft && !banded && automation.awaitingEnable;
  const line = useRef<HTMLDivElement>(null);
  const given = useGivenUp(line, 1, [i18n.language, automation.id, automation.enabled, starts, awaiting, draft, numbered].join());
  return <div ref={line} data-automation-meta className="mb-1 flex min-h-control-sm items-center gap-3 text-sm text-muted">
    {numbered && <span data-automation-id className="flex flex-none items-center gap-1.5 text-xs font-medium text-ink tabular-nums">
      <AutomationNumber id={automation.id} automation={automation} />
    </span>}
    <span data-automation-starts className="min-w-0 truncate" title={starts}>{starts}</span>
    {automation.enabled && next && <span data-automation-next className="flex-none">{t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}</span>}
    <div className="ms-auto flex flex-none items-center gap-2">
      {draft && <AutomationMark automation={automation} />}
      {awaiting && <Tag data-automation-mark="awaiting" className="flex-none text-turn">{t("mark.awaiting")}</Tag>}
      <AutomationToggle automation={automation} variant="detail" brief={draft || given > 0} onNeedSetup={onRead} />
    </div>
  </div>;
}

function PaneTabs({ pane, setPane }: { pane: AutomationPane; setPane: (pane: AutomationPane) => void }) {
  const { t } = useTranslation("automations");
  return <div role="group" data-reader-entries aria-label={t("list.views")} className={cn(TAB_ROW, ENTRY_ROW)}>
    <TabMarker current='[aria-current="page"]' />
    {automationPanes.map(each => <button key={each} type="button" data-automation-pane={each}
      aria-current={pane === each ? "page" : undefined} onClick={() => { if (pane !== each) setPane(each); }} className={TAB}>
      <TabLabel>{t(`pane.${each}`)}</TabLabel>
    </button>)}
  </div>;
}

function DeleteSection({ automation, onDeleted }: { automation: Automation; onDeleted?: () => void }) {
  const { t } = useTranslation("automations");
  const [asking, setAsking] = useState(false);
  const remove = useAutomationAct({ errorToast: false });
  const writeDisabled = useSendDisabled();
  const confirm = (reason: string) => remove.mutate({ act: "delete", automation, reason }, { onSuccess: () => {
    setAsking(false);
    if (onDeleted) onDeleted();
    else closeReaderStep();
  } });
  return <section data-automation-delete-section className={SECTION}>
    <SettingLines><SettingLine name={<span>{t("deleteDialog.section")}</span>}>
      <Button type="button" variant="outline" className="text-error" data-automation-delete disabled={writeDisabled}
        onClick={() => { remove.reset(); setAsking(true); }}>{t("delete")}</Button>
    </SettingLine></SettingLines>
    {asking && <DeleteAutomationDialog automation={automation} onOpenChange={setAsking} onDelete={confirm} pending={remove.isPending} failure={remove.error} />}
  </section>;
}

/** Every section of the overview after the first: a rule with the same room above and below it, as between the rows of what it does. */
const SECTION = "mt-3 border-t border-line pt-3";

/** What a band asks for, by its ground: the person's turn, on the frame of a question that waits for them in a task;
 * a failure to look at; or a note that nothing went wrong. */
const BAND_TONE = { turn: "border border-history-turn-wait-line bg-history-turn-wait", error: "border border-error-line bg-error-wash", quiet: "border border-line bg-well" };

function BandFrame({ title, action, tone = "turn", children, ...data }: {
  title: ReactNode; action?: ReactNode; tone?: keyof typeof BAND_TONE; children: ReactNode; [data: `data-${string}`]: unknown;
}) {
  return <ReaderCardFrame {...data} className={cn("mb-3 px-3 py-2", BAND_TONE[tone])}>
    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-sm font-semibold text-ink">{title}</h3>
      {action}
    </div>
    {children}
  </ReaderCardFrame>;
}

/** A band's buttons, the one it is there for first, with the field for a reason a press away: few write one. */
function BandActs({ reason, children }: { reason?: Omit<ComponentProps<typeof ChangeReasonField>, "className">; children: ReactNode }) {
  const { t } = useTranslation("automations");
  const [writing, setWriting] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  useEffect(() => { if (writing) field.current?.querySelector("input")?.focus({ preventScroll: true }); }, [writing]);
  return <>
    <div className="mt-2 flex flex-wrap items-center gap-2 [--touch-room-y:--spacing(1)]">
      {children}
      {reason && <Button variant="quiet" data-automation-reason aria-expanded={writing} disabled={reason.disabled}
        onClick={() => setWriting(!writing)}>{t("band.writeReason")}<DisclosureChevron open={writing} /></Button>}
    </div>
    {/* The fold clips its foot: 4px of it is room for the field's focus ring, as in DialogFooter. */}
    {reason && <DisclosureBody open={writing}><div ref={field}><ChangeReasonField {...reason} className="mt-2 max-w-xl pb-1" /></div></DisclosureBody>}
  </>;
}

/** The way into what changed in the program, after the words that say what changed; it opens on the ordinary ground. */
function VersionDiffEntry({ id, before, after, children }: { id: string; before: string; after: string; children?: ReactNode }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false), opening = useOpening(open);
  return <div className="mb-1">
    <p dir="auto" className="m-0 text-sm">
      {children}{children ? " " : null}
      <Button variant="ref" data-automation-diff aria-expanded={open} aria-busy={opening.busy || undefined} className="touch-target inline-flex items-center gap-1 align-baseline text-sm [--touch-room-x:--spacing(2)] [--touch-room-y:--spacing(3)]"
        onClick={() => setOpen(!open)}>{t("band.diff")}{opening.mark}</Button>
    </p>
    <OpeningBody opening={opening}>
      <div className="mt-1"><VersionDiff id={id} before={before} after={after} /></div>
    </OpeningBody>
  </div>;
}

function FailedBand({ automation, attention, onRead }: {
  automation: Automation; attention: NonNullable<ReturnType<typeof automationAttention>>; onRead?: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const run = attention.run;
  const band = attention.band;
  if (!band) return null;
  const version = automation.live ?? automation.latest;
  const choices = version.facts.ai;
  const ai = run?.digest === version.digest
    ? choices.find(choice => choice.name === (run.aiAlias ?? null)) ?? (choices.length === 1 ? choices[0] : null) : null;
  const why = run && (ai && run.reasonKind === "ai_unavailable" ? t("band.aiUnavailable", { ai: aiName(ai) })
    : reasonText(t, run));
  const recovery = run ? failureRecovery(run) : band;
  // What the program itself wrote is shown as it is, on its own line, under the words that say the program failed.
  const written = run && programFailed(run) ? why : null;
  const reason = "reason" in band ? t(band.reason) : null;
  const said = written ? t("runs.reason.program_failed") : why;
  const detail = said ? failureSentence(said, t("sentenceEnd")) : null;
  const description = reason && detail ? t("reason.withDetail", { reason, detail }) : reason ?? detail;
  return <BandFrame data-automation-band="failed" data-automation-attention={band.label} tone={band.tone === "error" ? "error" : "quiet"}
    title={<span className="flex flex-wrap items-center gap-x-1.5">
      <Icon name={band.icon} aria-hidden="true" className={cn("size-4 flex-none", band.color)} />
      <span className={band.color === "text-error" ? band.color : undefined}>{t(band.label)}</span>
      <time dateTime={attention.at} className="text-xs font-normal tabular-nums text-muted">{formatLogTime(attention.at, i18n.language)}</time></span>}
    action={recovery.action && (recovery.action === "ai" || onRead) && <Button variant="outline" data-automation-band-act=""
      onClick={() => { if (recovery.action === "ai") openSettings("ai"); else onRead?.(); }}>
      {recovery.action === "ai" ? t("band.agentSettings") : t("band.readRuns")}</Button>}>
    <div className="text-sm">
      {description && <p data-automation-failure-reason className="m-0">{description}</p>}
      {written && <p data-automation-failure-written dir="auto" className="m-0 whitespace-pre-wrap text-muted">{written}</p>}
      <p data-automation-failure-next className="m-0 mt-1">{t(recovery.next)}</p>
    </div>
  </BandFrame>;
}

function failureSentence(text: string, end: string) {
  const words = text.trim();
  return /\p{Sentence_Terminal}$/u.test(words) ? words : words + end;
}

/** A band's title while a new version waits: that one is there, and since when. */
function NewVersionTitle({ version }: { version: Version }) {
  const { t, i18n } = useTranslation("automations");
  return t("band.awaitingTitle", { time: formatLogTime(version.savedAt, i18n.language) });
}

/** What turning a new version on changes from `base`, the one on now or last: who asked for it, its words, its program. */
function NewVersion({ id, latest, base }: { id: string; latest: Version; base: NonNullable<Automation["lastEnabled"]> }) {
  const { t } = useTranslation("automations");
  return <>
    {latest.savedBy.kind === "coordinator" && latest.savedBy.request && <p className="m-0 text-sm text-muted">{t("band.madeByAsk", { words: latest.savedBy.request })}</p>}
    <VersionDiffEntry id={id} before={base.digest} after={latest.digest}>
      <DiffPieces pieces={wordChanges(base.docs.run.summary, latest.docs.run.summary)} />
    </VersionDiffEntry>
  </>;
}

function AwaitingBand({ automation, live, onRead }: { automation: Automation; live: Version; onRead: () => void }) {
  const { t } = useTranslation("automations");
  const act = useAutomationAct();
  const writeDisabled = useSendDisabled();
  const busy = useAutomationBusy(automation.id);
  const latest = automation.latest;
  const [always, setAlways] = useState(false);
  useEffect(() => { setAlways(false); }, [automation.id, latest.digest, automation.editApproval.setting, automation.editApproval.effective]);
  const status = automation.editStatus;
  const approvalReason = status.state === "awaiting" ? status.reason : null;
  const needsBand = missingDestination(latest);
  const [reason, setReason] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [discardReason, setDiscardReason] = useState("");
  const enable = () => {
    if (needsBand) { onRead(); return; }
    act.mutate({ act: always ? "enable-without-review" : "enable", automation, reason: changeReasonText(reason) });
  };
  const closeDiscard = () => {
    setDiscarding(false);
    setDiscardReason("");
    act.reset();
  };
  return <BandFrame data-automation-band="awaiting" title={<NewVersionTitle version={latest} />}>
    <NewVersion id={automation.id} latest={latest} base={live} />
    {approvalReason === "manual" && !needsBand && <label data-automation-always className="mb-1 flex items-center gap-2 text-sm narrow:min-h-8">
      <input type="checkbox" name="always-skip" checked={always} disabled={writeDisabled || busy}
        onChange={event => setAlways(event.target.checked)} />
      {t("approval.alwaysSkip")}
    </label>}
    <BandActs reason={needsBand ? undefined : { id: `automation-switch-reason-${automation.id}`, value: reason, onChange: setReason, disabled: writeDisabled || busy }}>
      <Button data-automation-band-act disabled={writeDisabled || busy} onClick={enable}>{t(needsBand ? "band.checkVersion" : "band.switchVersion")}</Button>
      <Button variant="outline" data-automation-discard disabled={writeDisabled || busy}
        onClick={() => { act.reset(); setDiscardReason(""); setDiscarding(true); }}>{t("band.discard")}</Button>
      {discarding && <Dialog open sending={busy} onOpenChange={open => { if (!open) closeDiscard(); }}>
        <DialogContent data-automation-discard-confirm>
          <DialogHeading title={t("discard.title")} description={t("discard.body")} />
          <DialogBody>
            <ChangeReasonField id={`automation-discard-reason-${automation.id}`}
              value={discardReason} onChange={setDiscardReason} disabled={busy} />
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={closeDiscard}>{t("cancel")}</Button>
              <Button data-automation-discard-yes disabled={busy}
                onClick={() => { act.mutate({ act: "discard", automation, reason: changeReasonText(discardReason) }, { onSuccess: () => { setDiscarding(false); setDiscardReason(""); } }); }}>{t("discard.do")}</Button>
            </DialogFooter>
          </DialogBody>
        </DialogContent>
      </Dialog>}
    </BandActs>
  </BandFrame>;
}

function VersionDiff({ id, before, after }: { id: string; before: string; after: string }) {
  const { t } = useTranslation("automations");
  const oldFiles = useVersionFiles(id, before, true);
  const newFiles = useVersionFiles(id, after, true);
  const failed = oldFiles.error ? oldFiles : newFiles.error ? newFiles : null;
  const diff = useMemo(() => {
    if (!oldFiles.data || !newFiles.data) return "";
    const old = new Map(oldFiles.data.map(file => [file.path, file.text]));
    const next = new Map(newFiles.data.map(file => [file.path, file.text]));
    return buildFilesPatch(old, next).patch;
  }, [oldFiles.data, newFiles.data]);
  const parsed = useMemo(() => (diff ? readDiff(diff) : null), [diff]);
  if (failed) return <ReadFailure what={t("code.failed")} error={failed.error} retry={() => failed.refetch()} />;
  if (!oldFiles.data || !newFiles.data) return <PendingRegion pending shape="rows" />;
  return <div data-automation-source-diff>
    {diff && parsed ? (
      <UnifiedFileDiff
        key={`${id}:${before}:${after}`}
        diff={diff}
        parsedDiff={parsed}
      />
    ) : <p className="m-0 text-sm text-muted">{t("code.noDiff")}</p>}
  </div>;
}

/** A trial needs no turning on: it stands over the results, where its own comes, and beside turning on. */
function TryButton({ onTry, brief }: { onTry: () => void; brief?: boolean }) {
  const { t } = useTranslation("automations");
  return <Button variant="outline" data-automation-try className="flex-none" aria-label={t("try.open")} title={t("try.open")} onClick={onTry}>
    <Icon name="trial" className="size-4" />{!brief && t("try.open")}
  </Button>;
}

/** What turning on would do, and the button that does it. */
function BeforeOnBand({ automation, onTry, onBack }: { automation: Automation; onTry: () => void; onBack?: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const act = useAutomationAct();
  const busy = useAutomationBusy(automation.id);
  const writeDisabled = useSendDisabled();
  const latest = automation.latest;
  const missing = missingDestination(latest);
  const [reason, setReason] = useState("");
  useStayWhileSending(busy && !!onBack);
  const held = writeDisabled || busy || missing;
  const intents = latest.preview?.intents ?? [], changes = changesTexts(t, latest.facts.when, i18n.language);
  const block = missing ? t("band.destinationsMissing") : null;
  // While a destination is being entered, a phone shows its form in place of turning on, which waits for it.
  const [entering, setEntering] = useState(0);
  const enter = useCallback((open: boolean) => setEntering(count => count + (open ? 1 : -1)), []);
  const base = automation.awaitingEnable ? automation.live ?? automation.lastEnabled : null;
  const enable = <div className={entering > 0 ? "narrow:hidden" : undefined}>
    {block && <p id={`enable-block-${automation.id}`} className="m-0 mb-1 text-sm text-muted">{block}</p>}
    <BandActs reason={{ id: `automation-before-reason-${automation.id}`, value: reason, onChange: setReason, disabled: writeDisabled || busy }}>
      <Button data-automation-band-act disabled={held} aria-describedby={block ? `enable-block-${automation.id}` : undefined}
        onClick={() => { act.mutate({ act: "enable", automation, reason: changeReasonText(reason) }); }}>{t("band.turnOn")}</Button>
      <TryButton onTry={onTry} />
    </BandActs>
  </div>;
  return <BandFrame data-automation-band="before-on" title={base ? <NewVersionTitle version={latest} /> : t("band.beforeTitle")}
    action={onBack && <Button variant="outline" data-automation-band-back disabled={busy} onClick={onBack}>{t("cancel")}</Button>}>
    {base && <NewVersion id={automation.id} latest={latest} base={base} />}
    <SummaryGrid stackOnNarrow className="my-2 text-sm empty:hidden">
      {missing && latest.facts.outside.length > 0 && <Fact name={t("about.destinations")}><DestinationRows automation={automation} names={latest.facts.outside} onEnter={enter} /></Fact>}
      {changes.length > 0 && <Fact name={t("band.changes")}>{changes.map(text => <p key={text} data-automation-changes className="m-0">{text}</p>)}</Fact>}
      {latest.facts.coordinator && <Fact name={t("band.coordinator")}><span data-automation-coordinator-access>{t("band.coordinatorNote")}</span></Fact>}
      {outsideEffects(latest).length > 0 && <Fact name={t("band.direct")}><DirectEffects version={latest} /></Fact>}
      {intents.length > 0 && <Fact name={t("band.tried")}>{intents.map((operation, at) => <IntentLine key={at} operation={operation} automation={automation} />)}</Fact>}
    </SummaryGrid>
    {enable}
  </BandFrame>;
}

function AboutPane({ automation, destinationsAbove, onDeleted }: {
  automation: Automation; destinationsAbove: boolean; onDeleted?: () => void;
}) {
  const { t } = useTranslation("automations");
  const version = automation.live ?? automation.latest;
  const { facts, docs } = version;
  const [senders, setSenders] = useState(false), sending = useOpening(senders), listed = useAutomationFacts().facts.find(each => each.automation.id === automation.id);
  const notes = whenNotes(t, facts.when);
  const isSignal = facts.when.on[0]?.event === "signal";
  // A clock starts as many as it was set to; only what comes from outside can come near the limit unforeseen.
  const busiest = automation.enabled && !automation.awaitingEnable && facts.when.on.some(({ event }) => event !== "schedule") ? automation.week.busiestDay : 0;
  const ai = aiPills(t, facts);
  const limits = limitItems(t, facts);
  const next = useUpcoming(automation, automation.enabled);

  const stages: { key: string; title: string; content: ReactNode; ai?: string[]; below?: ReactNode }[] = [
    { key: "start", title: t("about.when"),
      content: <>
        <p className="m-0 font-medium">{whenText(t, facts.when, facts.limits.timezone)}</p>
        {automation.enabled && next && <p className="m-0">
          <Button variant="ref" data-automation-see-calendar className="touch-target [--touch-room-y:--spacing(3)]"
            onClick={() => openAutomationCalendar({ id: automation.id, day: localDay(Date.parse(next)), holds: (place, query) => !!listed && matchesAutomation(listed, place, query) })}>{t("about.seeCalendar")}</Button>
        </p>}
        {notes.length > 0 && <p className="m-0 text-xs text-muted">{notes.join(t("join"))}</p>}
        {isSignal && <Button variant="ref" size="note" data-automation-senders aria-expanded={senders} aria-busy={sending.busy || undefined} className="touch-target items-baseline [--touch-room-y:--spacing(4)]"
          onClick={() => setSenders(!senders)}>{t(automation.hook.exists ? "about.hookDetails" : "about.cliDetails")}<InlineDisclosureMark open={senders} busy={sending.waited} /></Button>}
      </>,
      // Its commands need the whole width.
      below: isSignal && <OpeningBody opening={sending}><div className="pt-2"><Sender automation={automation} /></div></OpeningBody> },
    ...(docs.condition || ai.condition.length > 0 ? [{ key: "condition", title: t("about.condition"),
      content: docs.condition && <ProgramText doc={docs.condition} />, ai: ai.condition }] : []),
    { key: "run", title: t("about.run"), content: <ProgramText doc={docs.run} />, ai: ai.run },
    ...(ai.other.length > 0 ? [{ key: "ai", title: t("about.ai"), content: ai.other.map(text => <p key={text} className="m-0">{text}</p>) }] : []),
    ...(automation.live && outsideEffects(version).length > 0 ? [{ key: "direct", title: t("band.direct"), content: <DirectEffects version={version} /> }] : []),
    ...(!destinationsAbove && facts.outside.length ? [{ key: "destinations", title: t("about.destinations"),
      content: <DestinationRows automation={automation} names={facts.outside} /> }] : []),
  ];
  return <div data-automation-about>
    <SettingLines className="mb-3 border-b border-line pb-3">
      {/* What runs before others goes on in place of the words, not to the list of results. */}
      {!facts.when.on.some(({ before }) => before) && <ResultsChoice automation={automation} />}
      <EditApprovalChoice automation={automation} />
    </SettingLines>
    {/* One column of names for what it does and its limits, so every value starts at one line; a long name wraps rather than narrow them all. */}
    <dl className="m-0 grid grid-cols-[minmax(--spacing(20),max-content)_minmax(0,1fr)] gap-x-4 text-sm [&_dt]:max-w-48">
      <div data-automation-flow className="col-span-2 grid grid-cols-subgrid">
        {stages.map(({ key, title, content, ai, below }, index) => <div key={key} data-automation-stage={key}
          className={cn("col-span-2 grid grid-cols-subgrid items-baseline py-3", !!ai?.length && "gap-y-2", index === 0 ? "pt-0" : "border-t border-line")}>
          <Fact name={title}>{content}</Fact>
          {!!ai?.length && <Fact name={t("about.ai")}>{ai.map(text => <p key={text} className="m-0">{text}</p>)}</Fact>}
          {below && <dd className="col-span-2 m-0 min-w-0">{below}</dd>}
        </div>)}
      </div>
      <div data-automation-limits role="group" aria-label={t("about.limits")} className="col-span-2 grid grid-cols-subgrid items-baseline gap-y-2 border-t border-line pt-3">
        {limits.map(item => <Fact key={item.key} name={item.label}>
          {item.value}
          {item.key === "perDay" && busiest > 0 && busiest >= facts.limits.perDay * 0.8 &&
            <p data-automation-near-limit className="m-0 text-warn">{t("about.nearLimit", { count: busiest })}</p>}
        </Fact>)}
      </div>
      <Totals automation={automation} />
    </dl>
    <ProgramSpecs docs={docs} />
    <DeleteSection automation={automation} onDeleted={onDeleted} />
  </div>;
}

/** What its runs have come to so far, trials aside. */
function Totals({ automation: { live, latest, stats } }: { automation: Automation }) {
  const { t } = useTranslation("automations"), { t: treeT } = useTranslation("tree");
  if (!stats || stats.calls === 0 || stats.durationMs === 0) return null;
  return <div data-automation-stats className="col-span-2 mt-3 grid grid-cols-subgrid items-baseline border-t border-line pt-3">
    <Fact name={t("stats.total")}>
      <span className="flex flex-wrap gap-x-3 tabular-nums">
        <span>{startsText(t, (live ?? latest).facts.when, stats.calls)}</span>
        <span>{statsDurationText(stats.durationMs, t, treeT)}</span>
        {stats.tokens > 0 && <span>{t("stats.tokenCount", { tokens: tokenText(stats.tokens) })}</span>}
      </span>
    </Fact>
  </div>;
}

/** How this automation tells its results. */
function ResultsChoice({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const save = useResultChoice(automation.id);
  const writeDisabled = useSendDisabled();
  const choices = (["urgent", "list", "history"] as const).map(value =>
    ({ value, name: t(`results.choice.${value}`), hint: t(`results.choice.${value}Hint`) }));
  return <SettingChoice data-automation-result-choice={automation.results.choice} name={t("results.choice.label")} note={t("results.choice.always")}
    choices={choices} value={automation.results.choice} disabled={writeDisabled}
    onChoose={value => save.mutate(value, { onSuccess: () => notify.success(t("results.choice.saved", { choice: t(`results.choice.${value}`) })) })} />;
}

/** Whether a new version takes over at once or waits for the person. */
function EditApprovalChoice({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const projects = useProjects();
  const saved: AutomationApprovalSettingInput = automation.editApproval.setting ?? "inherit";
  const choices = approvalChoices(t, automation.editApproval.inherited, projects).map(([value, name]) => ({ value, name, hint: t(`approval.help.${value}`) }));
  const labelOf = (value: AutomationApprovalSettingInput) => choices.find(each => each.value === value)?.name ?? value;
  const act = useAutomationAct({ errorToast: false });
  const busy = useAutomationBusy(automation.id);
  const writeDisabled = useSendDisabled();
  const [pending, setPending] = useState<AutomationApprovalSettingInput | null>(null);
  return <>
    <SettingChoice data-automation-approval="" data-edit-approval={automation.editApproval.effective} data-edit-approval-setting={saved}
      name={t("approval.rowLabel")} note={t("approval.help.lead")} choices={choices} value={saved} disabled={writeDisabled || busy}
      onChoose={next => { act.reset(); setPending(next); }} />
    {pending && (
      <ChangeReasonDialog
        title={t("approval.dialogTitle", { id: automation.id, name: automation.name })}
        description={<p className="m-0 text-sm text-muted">{labelOf(saved)} → {labelOf(pending)}</p>}
        confirmLabel={t("approval.dialogConfirm")}
        cancelLabel={t("cancel")}
        pending={act.isPending}
        error={act.error ? problemText(act.error) : undefined}
        dialogData={{ "data-automation-approval-confirm": pending }}
        confirmData={{ "data-automation-approval-confirm-yes": "" }}
        onCancel={() => { act.reset(); setPending(null); }}
        onConfirm={reason => act.mutate({ act: "approval", automation, approval: pending, reason }, {
          onSuccess: () => setPending(null),
        })}
      />
    )}
  </>;
}

function DirectEffects({ version }: { version: Version }) {
  const { t } = useTranslation("automations");
  return <>
    {outsideEffects(version).map((effect, at) => <p key={at} className="m-0">{t(`effect.${effect.kind}`)}{effect.text && <>{t("colon")}{effect.text}</>}</p>)}
    <p className="m-0 text-xs text-muted">{t("band.directNote")}</p>
  </>;
}

/** What a function does, in its author's words: the first sentence says it, the rest is read under it. */
function ProgramText({ doc }: { doc: Doc }) {
  return <div dir="auto" className="flex flex-col gap-y-2 text-sm">
    <div className="font-medium"><MarkdownBody variant="note" text={doc.summary} task={null} onFollow={followTask} /></div>
    {doc.body && <MarkdownBody variant="note" text={doc.body} task={null} onFollow={followTask} />}
  </div>;
}

function ProgramSpecs({ docs }: { docs: Version["docs"] }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const plain = (text: string) => nodeWords(inlineNodes(text, { markdown: true }));
  const specs = [
    { doc: docs.condition, title: t("about.condition") },
    { doc: docs.run, title: t("about.run") },
  ].flatMap(({ doc, title }) => doc && (doc.params.length || doc.returns || doc.throws.length) ? [{ doc, title }] : []);
  if (!specs.length) return null;
  return <div className={cn(SECTION, "text-sm")}>
    <h3 className="m-0 text-sm">
      <DisclosureRow data-automation-specs open={open} onClick={() => setOpen(!open)}
        className="hang min-h-(--control) font-semibold text-ink hover:bg-hover">{t("about.specs")}</DisclosureRow>
    </h3>
    <DisclosureBody open={open} release>
      <p className="m-0 mt-1 text-muted">{t("about.specsNote")}</p>
      {specs.map(({ doc, title }) => <section key={title} className="mt-1">
        {specs.length > 1 && <h4 className="m-0 mt-1 text-sm font-medium">{title}</h4>}
        <SummaryGrid stackOnNarrow className="my-1 text-sm">
          {doc.params.length > 0 && <Fact name={t("about.takes")}>{doc.params.map(param => plain(param.text)).join(t("join"))}</Fact>}
          {doc.returns && <Fact name={t("about.returns")}>{plain(doc.returns)}</Fact>}
          {doc.throws.length > 0 && <Fact name={t("about.throws")}>{doc.throws.map(plain).join(t("join"))}</Fact>}
        </SummaryGrid>
      </section>)}
    </DisclosureBody>
  </div>;
}

/** What its runs came to; the tab it opens on. */
function LogPane({ automation, onOpen, onTry, onTurnOn }: {
  automation: Automation; onOpen: (result: Result) => void; onTry: () => void; onTurnOn?: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const [filter, setFilter] = useKeptReading<ResultFilter>("filter", "all");
  const read = useAutomationRunResults(automation.id, filter);
  const { counts } = useAutomationRunResults(automation.id);
  useReadResults(automation);
  const run = useOpenAutomation(useContext(DeskTabsContext), "run");
  const line = useRef<HTMLDivElement>(null);
  // So that no filter's name is cut, the trial gives up its words, and then goes to a line of its own.
  const given = useGivenUp(line, 2, [i18n.language, automation.id, filter, JSON.stringify(counts)].join());
  return <div data-automation-runs>
    <div ref={line} className={cn("mb-3 flex items-center justify-end gap-3", given > 1 && "flex-wrap")}>
      <div className={cn("flex min-w-0", given > 1 ? "basis-full" : "flex-1")}><ResultFilters track height="control" counts={counts} value={filter} onChange={setFilter} /></div>
      <TryButton onTry={onTry} brief={given === 1} />
    </div>
    <RunResults read={read} onOpen={onOpen} isActive={isResultOf(run)} empty={filter !== "all" ? <Message tone="empty" size="line" title={t("runs.emptyFiltered")} />
      : <Message tone="empty" size="line" title={t("runs.empty")} action={onTurnOn && { label: t("runs.openSettings"), run: onTurnOn, data: { "data-automation-turn-on": "" } }} />} />
  </div>;
}

function CodePane({ automation }: { automation: Automation }) {
  const { t, i18n } = useTranslation("automations");
  const { latest, live } = automation;
  const [version, setVersion] = useState<string | null>(null);
  const [file, setFile] = useState("main.ts");
  const [compare, setCompare] = useState(false), comparing = useOpening(compare);
  const versions = useAutomationVersions(automation);
  const shown = versions.data?.find(each => each.digest === version)
    ?? versions.data?.find(each => each.digest === latest.digest);
  const digest = shown?.digest ?? version ?? latest.digest;
  const baseline = live?.digest !== digest ? live?.digest : undefined;
  const switchable = shown && digest !== latest.digest && digest !== live?.digest;
  const files = useVersionFiles(automation.id, digest, true);
  const act = useAutomationAct({ errorToast: false });
  const writeDisabled = useSendDisabled(), busy = useAutomationBusy(automation.id);
  const [switching, setSwitching] = useState(false);
  const path = files.data?.some(each => each.path === file) ? file : files.data?.[0]?.path;
  const text = files.data?.find(each => each.path === path)?.text;
  const now = Date.now();
  return <div data-automation-code>
    <p className="m-0 mb-3 text-sm text-muted [word-break:auto-phrase]">{t("code.lead")}</p>
    {versions.error ? <ReadFailure what={t("code.versionsFailed")} error={versions.error} retry={() => versions.refetch()} />
      : !versions.data ? <PendingRegion pending shape="rows" />
      : <div className="mb-3 flex flex-wrap items-center gap-2 [--touch-room-y:--spacing(1)]">
        <NativeSelect data-automation-versions aria-label={t("code.versions")} value={digest}
          className="min-w-0 border-lit-line text-sm"
          onChange={event => { setVersion(event.currentTarget.value); setCompare(false); }}>
          {versions.data.map(each => {
            const status = each.digest === live?.digest ? "live" : each.digest !== latest.digest ? undefined
              : !live ? "next" : automation.awaitingEnable ? "pending" : undefined;
            const number = t("code.versionNumber", { number: each.number });
            return <option key={each.digest} value={each.digest} data-version-status={status}>
              {status ? t("code.versionStatus", { version: number, status: t(({ live: "code.running", next: "code.next", pending: "mark.awaiting" } as const)[status]) }) : number}
            </option>;
          })}
        </NativeSelect>
        {shown && <span data-version-saved className="text-xs text-muted tabular-nums">
          {`${formatCalendarDate(Date.parse(shown.savedAt), now, i18n.language)} ${formatClock(shown.savedAt)}`}
        </span>}
        {(baseline || switchable) && <div className="ml-auto flex flex-none gap-2">
          {baseline && <Button variant="outline" data-automation-compare aria-expanded={compare} aria-busy={comparing.busy || undefined} aria-label={t("code.compareLive")} title={t("code.compareLive")}
            onClick={() => setCompare(!compare)}>{t("code.compare")}{comparing.mark}</Button>}
          {switchable && <Button variant="outline" data-automation-switch
            disabled={writeDisabled || busy} onClick={() => { act.reset(); setSwitching(true); }}>{t("code.switchTo")}</Button>}
        </div>}
        {switching && shown && <ChangeReasonDialog title={t("code.switchTitle", { number: shown.number })} confirmLabel={t("code.switch")}
          cancelLabel={t("cancel")} pending={busy} error={act.error ? problemText(act.error) : undefined}
          confirmData={{ "data-automation-switch-yes": "" }} onCancel={() => setSwitching(false)}
          onConfirm={reason => act.mutate({ act: "switch", automation, version: digest, reason }, { onSuccess: () => setSwitching(false) })} />}
      </div>}
    {baseline && <OpeningBody opening={comparing}>
      <div className="mb-3"><VersionDiff id={automation.id} before={baseline} after={digest} /></div>
    </OpeningBody>}
    {files.error ? <ReadFailure what={t("code.failed")} error={files.error} retry={() => files.refetch()} />
      : !files.data ? <PendingRegion pending shape="rows" />
      : text !== undefined && <div data-automation-source>
        <SourceCode text={text} path={path} copyKey={digest} wrap header={files.data.length === 1
          ? <span data-automation-file={path} className="px-1 font-mono text-xs">{path}</span>
          : <div data-tab-row aria-label={t("pane.code")} className={cn(TAB_ROW, "px-0")}>
            <TabMarker current='[aria-current="page"]' />
            {files.data.map(each => (
              <button key={each.path} type="button" data-automation-file={each.path} aria-current={each.path === path ? "page" : undefined}
                onClick={() => setFile(each.path)} className={cn(TAB, "focus-inset font-mono text-xs")}>
                <span>{each.path}</span>
                {each.path === "main.ts" && <span className="font-sans font-normal text-muted">{t("code.entry")}</span>}
              </button>
            ))}
          </div>
        } />
      </div>}
  </div>;
}

/** The direct operations read from the automation program. */
function outsideEffects(version: Version): { kind: string; text: string }[] {
  return version.direct ?? [];
}
