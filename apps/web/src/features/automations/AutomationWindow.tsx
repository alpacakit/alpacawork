import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { BlockedButton } from "@/components/ui/blocked-button";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { ChangeReasonDialog } from "@/components/settings/ChangeReasonDialog";
import { ChangeReasonField, changeReasonText } from "@/components/settings/ChangeReasonField";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Icon, type IconName } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { NativeSelect } from "@/components/ui/native-select";
import { DisclosureBody, DisclosureChevron, DisclosureRow, InlineDisclosureMark, MoreLine } from "@/components/ui/disclosure";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { TaskLabel } from "@/components/ui/state-label";
import { TaskId } from "@/components/ui/task-id";
import { HelpTip } from "@/components/ui/tip";
import { Tag } from "@/components/ui/tag";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { OpenedPlace, useOpeningState } from "@/components/ui/opened-place";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg, TAB, TAB_ROW, TabLabel, TabMarker } from "@/components/ui/tabs";
import { SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { inlineNodes, nodeWords } from "@/domain/markdown";
import { groupOf } from "@/domain/automations";
import { useGivenUp } from "@/lib/line-room";
import { cn } from "@/lib/utils";
import { syncScrolled, watchScrollEdge } from "@/lib/scroll-edge";
import type { Task } from "@/data/types";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { useNow } from "@/state/clock";
import { formatCalendarDate, formatClock, formatLogTime } from "@/domain/time";
import { closeReaderStep } from "@/state/history-step";
import { readerOpenedByPress, useViewStore } from "@/state/view-store";
import { openSettings } from "@/state/dialog-store";
import { readerBox, type ReaderMode } from "@/features/reader/Reader";
import { FrameButtons, InsertButton, ListPager, readerHeadBox } from "@/features/reader/ReaderHeader";
import { revealAutomationGroup, useAutomationListLayout } from "./list";
import { useListNavigation } from "@/features/tree/list-navigation";
import { automationAttention, failureRecovery } from "./attention";
import { keepFocusInside, StandingGrip, useSheetControl } from "@/features/reader/TaskSheet";
import { COLUMN } from "@/features/reader/reading-column";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { useAutomationAct, useAutomationBusy, useAutomationRuns, useAutomationVersions, useMadeTasksByAutomation, useReadResults, useShownAutomation, useUpcoming, useVersionFiles } from "./data";
import { clearFocusBeforeOn, clearFocusedRun, useFocusBeforeOn, useFocusedRun, useOpenedResult } from "./open";
import { followTask } from "@/features/coordinator/follow-task";
import { useTaskCardOn } from "@/features/coordinator/TaskCard";
import { DestinationRows } from "./Destinations";
import { approvalChoices, type AutomationApprovalSettingInput } from "./approval-data";
import { problemText } from "@/features/forms/problem-text";
import { automationInDraft } from "@/features/coordinator/editor/draft";
import { tokenText } from "@/domain/tokens";
import { DeleteAutomationDialog } from "./DeleteAutomationDialog";
import { Sender } from "./SignalSender";
import { TryDialog } from "./TryDialog";
import { Fact, IntentLine, RunRow } from "./RunParts";
import type { AutomationPane } from "./place";
import { missingDestination, type Automation, type Doc, type Run, type Version } from "./shape";
import { aiName, aiPills, builtinAbout, limitItems, nextText, programFailed, reasonText, runWeight, statsDurationText, whenNotes, whenText } from "./words";
import { ReaderTitle } from "@/features/reader/ReaderTitle";
import { UnifiedFileDiff } from "@/features/reader/diff/DiffPages";
import { DiffPieces } from "@/features/reader/diff/DiffPieces";
import { CapCentred } from "@/components/ui/text-mark";
import { buildFilesPatch } from "@/features/reader/diff/text-diff";
import { readDiff } from "@/features/reader/diff/diff-files";
import { useEmbeddedDiffLook } from "@/features/reader/diff/use-embedded-diff-look";
import { ReaderCardFrame } from "@/features/reader/ReaderCardFrame";
import { SourceCode } from "@/features/reader/CodeBlock";
import { wordChanges } from "@/features/reader/diff/word-changes";
import { AutomationMark, AutomationScopeTile, BuiltinMark } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { RunDays } from "./RunDays";
import { ResultChoice } from "./ResultChoice";
import { useStickyHeads } from "@/features/reader/sticky-heads";
import { ChangesPane } from "./ChangesPane";
import { FilesPane } from "./FilesPane";
import { HEAD_ROW, ENTRY_ROW } from "@/components/ui/reading";
import { ringAsked } from "@/lib/asked-ring";
import { measureScrollGutter } from "@/lib/scroll-gutter";

export function AutomationWindow({ id, mode, inTab = false, preview, onDeleted }: {
  id: string; mode: ReaderMode; inTab?: boolean;
  preview?: { pane: AutomationPane; setPane: (pane: AutomationPane) => void };
  onDeleted?: () => void;
}) {
  const { t } = useTranslation("automations");
  const storePane = useViewStore(state => state.automation?.pane ?? "about");
  const [tabPane, setTabPane] = useState<AutomationPane>("about");
  const pane = preview?.pane ?? (inTab ? tabPane : storePane);
  const setPane = useCallback((next: AutomationPane) => {
    if (preview) preview.setPane(next);
    else if (inTab) setTabPane(next);
    else useViewStore.getState().setAutomationPane(next);
  }, [inTab, preview]);
  const { automation, read } = useShownAutomation(id);
  // Read beside it, not after it, so the history stands whole one read sooner.
  useAutomationRuns(pane === "log" ? id : null);
  const sheet = useSheetControl();
  const layout = useAutomationListLayout(), listed = useListNavigation();
  // Beside a list that draws this automation, the pager follows it; the results tab does.
  const navigation = listed.ids.includes(id) ? listed : layout.navigation;
  // The head is drawn from its row in the list until the automation is read.
  const known = automation ?? layout.automations?.find(each => each.id === id);
  const header = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scroller = useComposedRefs<HTMLDivElement>(content, measureScrollGutter);
  useEffect(() => {
    const area = content.current;
    const headerEl = header.current;
    if (!area || !headerEl) return;
    syncScrolled(headerEl, area.scrollTop);
    return watchScrollEdge(area, headerEl);
  }, [id, pane]);
  useStickyHeads(content);
  const group = automation ? groupOf(automation) : null;
  const beside = inTab && !preview, browsing = !beside;
  useLayoutEffect(() => { if (group && browsing) revealAutomationGroup(group); }, [id, group, browsing]);
  return <aside aria-label={t("window.label", { id })} data-reader-mode={mode} data-window="" data-automation-window={id}
    onKeyDown={sheet?.whole ? event => keepFocusInside(event, event.currentTarget) : undefined}
    className={cn("pane-side", inTab ? "flex min-h-0 flex-1 flex-col bg-surface text-ink" : readerBox(mode))}>
    {!inTab && <StandingGrip />}
    {/* Beside a task, the tab's own bar stands above and the number stands with the status, so the name comes first. */}
    {!beside && <header ref={header} {...(!inTab ? sheet?.grip : undefined)} className={`${readerHeadBox(mode)} @container/reader border-transparent data-scrolled:border-line`}>
      <div className={`-mr-3 flex min-w-0 items-center overflow-x-clip pr-3 text-xs text-muted ${HEAD_MARK_GAP}`}>
        <span data-automation-id className={`flex min-w-0 flex-1 items-center gap-1.5 font-medium text-ink tabular-nums ${HEAD_ROW}`}>
          <AutomationNumber id={id} automation={known} />
        </span>
        {navigation.ids.includes(id) && <span className={`flex flex-none items-center ${HEAD_ROW}`}>
          <ListPager id={id} navigation={navigation} labels={{ previous: t("window.previous"), next: t("window.next") }} />
        </span>}
        {!inTab && <FrameButtons />}
      </div>
    </header>}
    <div ref={scroller} data-automation-content data-reader-content data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-0 pb-(--foot-gap) scroll-gutter [overflow-wrap:anywhere]">
      {/* The head goes on at once, and its pager with it; what is read stays the former's until the next is whole. */}
      <OpenedPlace id={id} within="automation" waiting={<RegionSkeleton shape="reports" />} onShown={() => { if (content.current) content.current.scrollTop = 0; }}>
        {automation ? <Opened key={automation.id} automation={automation} pane={pane} setPane={setPane} inTab={beside} onDeleted={onDeleted} />
          : read.error ? <ReadFailure what={t("window.failed", { id })} error={read.error} retry={() => read.refetch()} />
          : <RegionSkeleton shape="reports" />}
      </OpenedPlace>
        <SheetScrollRoom />
    </div>
  </aside>;
}

/** Whose automation it is, its number, and the way to put it in a message. */
function AutomationNumber({ id, automation }: { id: string; automation: Pick<Automation, "name" | "project"> | null | undefined }) {
  const openedResult = useOpenedResult(id);
  return <>
    {automation && <AutomationScopeTile project={automation.project} />}
    <div className={`flex flex-none items-center gap-0.5 narrow:gap-0 ${HEAD_ROW}`}>
      <TaskId id={id} />
      <InsertButton key={id} id={id} disabled={!automation}
        onInsert={() => automation ? automationInDraft({ id, name: automation.name, run: openedResult }, { pressed: true }) : false} />
    </div>
  </>;
}

function Opened({ automation, pane, setPane, inTab, onDeleted }: {
  automation: Automation; pane: AutomationPane; setPane: (pane: AutomationPane) => void; inTab: boolean; onDeleted?: () => void;
}) {
  const { t } = useTranslation("automations");
  const [trying, setTrying] = useState(false);
  /** The version a press asked to turn on; each press is an object of its own, so pressing again is answered again. */
  const [reading, setReading] = useState<{ digest: string } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** The run whose changes were asked for; choosing a tab goes back to all of them. */
  const [changesRun, setChangesRun] = useState<number | null>(null);
  const choosePane = (next: AutomationPane) => { setChangesRun(null); setPane(next); };
  const showRunChanges = (number: number) => {
    setChangesRun(number);
    setPane("changes");
    body.current?.closest("[data-sheet-scroll]")?.scrollTo?.({ top: 0 });
  };
  const pressed = useViewStore(readerOpenedByPress);
  const focusBeforeOn = useFocusBeforeOn(state => state === automation.id);
  const shown = useOpeningState() === "shown";
  // Opened to turn it on, the band takes the focus instead.
  useEffect(() => { if (!inTab && pressed && shown && !focusBeforeOn && !reading) title.current?.focus({ preventScroll: true }); },
    [automation.id, pressed, inTab, shown, focusBeforeOn, reading]);
  const read = () => {
    setPane("about");
    setReading({ digest: automation.latest.digest });
  };
  useEffect(() => {
    if (!focusBeforeOn) return;
    read();
    clearFocusBeforeOn();
  }, [focusBeforeOn, automation.latest.digest]);
  // Never on, or off with a new version waiting: what turning on would do is said before it is asked for. With no AI to
  // run it, turning on is not offered.
  const draft = !automation.everEnabled && !automation.enabled && !automation.disabledReason;
  const standing = draft || !automation.enabled && automation.awaitingEnable && automation.disabledReason !== "ai_unavailable";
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
  const attention = automationAttention(automation);
  return <>
    <div data-head-title className={`relative mb-3 border-b border-line pb-1 ${COLUMN.title}`}>
      {/* On a phone, the sheet a tab opens in is headed by the name already. */}
      <div className={inTab ? "pt-3 narrow:hidden" : undefined}><ReaderTitle id={automation.id} title={automation.name} titleRef={title} /></div>
      <AutomationMetaTags automation={automation} numbered={inTab} draft={draft} onRead={read} onTry={() => setTrying(true)}
        banded={beforeOn || !!automation.live} />
      <PaneTabs pane={pane} setPane={choosePane} />
    </div>
    <div ref={body} className={COLUMN.body}><OpenedPlace id={pane} within={automation.id}><div>
      {pane === "log" ? <LogPane automation={automation} onShowChanges={showRunChanges} />
        : pane === "code" ? <CodePane key={automation.id} automation={automation} />
        : pane === "files" ? <FilesPane automation={automation} />
        : pane === "changes" ? <ChangesPane id={automation.id} run={changesRun} onAllRuns={() => setChangesRun(null)} /> : <>
        {attention?.band && <FailedBand automation={automation} attention={attention} setPane={setPane} />}
        {automation.disabledReason === "ai_unavailable" && <BandFrame data-automation-builtin-off="" tone="quiet" title={t("reason.builtinAiUnavailable")}
          action={<Button variant="outline" onClick={() => openSettings("ai")}>{t("ui:coordinatorCard.ai.settings")}</Button>}>
          <p className="m-0 text-sm text-muted">{t("builtin.configureAi")}</p>
        </BandFrame>}
        {beforeOn ? <BeforeOnBand automation={automation} onBack={asked && !standing ? () => setReading(null) : undefined} />
          : automation.awaitingEnable && automation.live && <AwaitingBand automation={automation} live={automation.live} onRead={read} />}
        <AboutPane automation={automation} destinationsAbove={beforeOn && missingDestination(automation.latest)}
          onDeleted={onDeleted} />
      </>}
    </div></OpenedPlace></div>
    {trying && <TryDialog key={automation.latest.digest} automation={automation} onClose={() => setTrying(false)}
      onSettings={() => { setTrying(false); read(); }}
      onTried={() => { setTrying(false); setPane("log"); }} />}
  </>;
}

/**
 * How it stands. `banded`: a band of the first tab says a new version waits. No tag says it again, on any tab: one
 * that came and went with the tabs would move them. `numbered`: no head
 * above says its number. A draft has no switch: it is turned on from its band. One line at every width and in every
 * language, so the tabs under it stand still from one automation to the next. Where not all of it fits, words that are
 * said elsewhere too are given up one at a time, and only then is the choice of results cut.
 */
function AutomationMetaTags({ automation, numbered, draft, banded, onRead, onTry }: {
  automation: Automation; numbered: boolean; draft: boolean; banded: boolean; onRead: () => void; onTry: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const showAwaiting = !draft && !banded && automation.awaitingEnable;
  const line = useRef<HTMLDivElement>(null);
  const given = useGivenUp(line, 4, [i18n.language, automation.id, automation.enabled, automation.results.choice, showAwaiting, draft, numbered].join());
  return <div ref={line} data-automation-meta className="mb-2 flex min-h-control-sm items-center gap-2 narrow:mt-2">
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {numbered && <span data-automation-id className="flex flex-none items-center gap-1.5 text-xs font-medium text-ink tabular-nums">
        <AutomationNumber id={automation.id} automation={automation} />
      </span>}
      {draft
        ? <AutomationMark automation={automation} awaitingSaid={banded} />
        : <>
          <AutomationToggle automation={automation} variant="detail" brief={given > 3} onNeedSetup={onRead} />
          <ResultChoice automation={automation} brief={given > 2} />
          {showAwaiting && <Tag data-automation-mark="awaiting" className="flex-none text-turn">{t("mark.awaiting")}</Tag>}
        </>}
      {/* The number's globe says it already. */}
      {automation.project === null && !numbered && <Tag data-automation-mark="global" className="flex-none">{t("scope.global")}</Tag>}
      {/* The first tab opens with the same words. */}
      {automation.builtin && given < 2 && <span className="flex flex-none"><BuiltinMark /></span>}
    </div>
    {/* A trial needs no turning on: it keeps this corner in every state. */}
    <Button variant="outline" size="small" data-automation-try className="touch-target flex-none" aria-label={t("try.open")} title={t("try.open")} onClick={onTry}>
      <Icon name="trial" className="size-4" />{given < 1 && t("try.open")}
    </Button>
  </div>;
}

const PANES = ["about", "log", "code", "files", "changes"] as const satisfies readonly AutomationPane[];
function PaneTabs({ pane, setPane }: { pane: AutomationPane; setPane: (pane: AutomationPane) => void }) {
  const { t } = useTranslation("automations");
  return <div role="group" data-reader-entries aria-label={t("list.views")} className={cn(TAB_ROW, ENTRY_ROW)}>
    <TabMarker place current='[aria-current="page"]' />
    {PANES.map(each => <button key={each} type="button" data-automation-pane={each}
      aria-current={pane === each ? "page" : undefined} onClick={() => { if (pane !== each) setPane(each); }} className={TAB}>
      <TabLabel>{t(`pane.${each}`)}</TabLabel>
    </button>)}
  </div>;
}

function DeleteSection({ automation, onDeleted }: { automation: Automation; onDeleted?: () => void }) {
  const { t } = useTranslation("automations");
  const [asking, setAsking] = useState(false);
  const remove = useAutomationAct({ errorToast: false });
  const writeDisabled = useWriteDisabled();
  const confirm = (reason: string) => remove.mutate({ act: "delete", automation, reason }, { onSuccess: () => {
    setAsking(false);
    if (onDeleted) onDeleted();
    else closeReaderStep();
  } });
  return <section data-automation-delete-section className={SECTION}>
    <BlockedButton type="button" variant="outline" className="text-error" data-automation-delete disabled={writeDisabled}
      align="start" blocked={automation.builtin ? t("translation:problem.reason.automation_builtin_delete") : undefined}
      onClick={() => { remove.reset(); setAsking(true); }}>{t("deleteDialog.section")}</BlockedButton>
    {asking && <DeleteAutomationDialog automation={automation} onOpenChange={setAsking} onDelete={confirm} pending={remove.isPending} failure={remove.error} />}
  </section>;
}

/** Every section of the overview after the first: the same rule, the same room, one kind of heading. */
const SECTION = "mt-4 border-t border-line pt-3";

function Section({ title, children, ...data }: { title: ReactNode; children: ReactNode; [data: `data-${string}`]: unknown }) {
  return <section {...data} className={SECTION}>
    <h3 className="m-0 mb-2 text-sm font-semibold text-ink">{title}</h3>
    {children}
  </section>;
}

/** What a band asks for, by its ground: the person's turn, on the frame of a question that waits for them in a task;
 * a failure to look at; or a note that nothing went wrong. */
const BAND_TONE = { turn: "border border-history-turn-wait-line bg-history-turn-wait", error: "border border-error/50 bg-error-wash", quiet: "border border-line bg-well" };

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
  const [open, setOpen] = useState(false);
  return <div className="mb-1">
    <p dir="auto" className="m-0 text-sm">
      {children}{children ? " " : null}
      <Button variant="ref" data-automation-diff aria-expanded={open} className="touch-target inline-flex items-center gap-1 align-baseline text-sm [--touch-room-x:--spacing(2)] [--touch-room-y:--spacing(3)]"
        onClick={() => setOpen(!open)}>{t("band.diff")}<DisclosureChevron open={open} /></Button>
    </p>
    <DisclosureBody open={open} release>
      <div className="mt-1"><VersionDiff id={id} before={before} after={after} /></div>
    </DisclosureBody>
  </div>;
}

function FailedBand({ automation, attention, setPane }: {
  automation: Automation; attention: NonNullable<ReturnType<typeof automationAttention>>; setPane: (pane: AutomationPane) => void;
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
    action={recovery.action && <Button variant="outline" data-automation-band-act=""
      onClick={() => { if (recovery.action === "ai") openSettings("ai"); else setPane("log"); }}>
      {recovery.action === "ai" ? t("ui:coordinatorCard.ai.settings") : t("band.readRuns")}</Button>}>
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
  const writeDisabled = useWriteDisabled();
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
    if (busy) return;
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
      {discarding && <Dialog open onOpenChange={open => { if (!open) closeDiscard(); }}>
        <DialogContent data-automation-discard-confirm>
          <DialogHeading title={t("discard.title")} />
          <DialogBody>
            <p className="m-0">{t("discard.body")}</p>
            <ChangeReasonField id={`automation-discard-reason-${automation.id}`} className="mt-type-block"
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
  const files = parsed?.kind === "files" ? parsed.files : [];
  const { showSource, actions } = useEmbeddedDiffLook(files);
  if (failed) return <ReadFailure what={t("code.failed")} error={failed.error} retry={() => failed.refetch()} />;
  if (!oldFiles.data || !newFiles.data) return <PendingRegion pending shape="rows" />;
  return <div data-automation-source-diff>
    {diff && parsed ? (
      <UnifiedFileDiff
        key={`${id}:${before}:${after}`}
        diff={diff}
        parsedDiff={parsed}
        split={false}
        showSource={showSource}
        headerActions={actions}
      />
    ) : <p className="m-0 text-sm text-muted">{t("code.noDiff")}</p>}
  </div>;
}

/** What turning on would do, and the button that does it. */
function BeforeOnBand({ automation, onBack }: { automation: Automation; onBack?: () => void }) {
  const { t } = useTranslation("automations");
  const act = useAutomationAct();
  const busy = useAutomationBusy(automation.id);
  const writeDisabled = useWriteDisabled();
  const latest = automation.latest;
  const missing = missingDestination(latest);
  const [reason, setReason] = useState("");
  const held = writeDisabled || busy || missing;
  const intents = latest.preview?.intents ?? [];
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
    </BandActs>
  </div>;
  return <BandFrame data-automation-band="before-on" title={base ? <NewVersionTitle version={latest} /> : t("band.beforeTitle")}
    action={onBack && <Button variant="outline" data-automation-band-back onClick={onBack}>{t("cancel")}</Button>}>
    {base && <NewVersion id={automation.id} latest={latest} base={base} />}
    <SummaryGrid stackOnNarrow className="my-2 text-sm empty:hidden">
      {missing && latest.facts.outside.length > 0 && <Fact name={t("about.destinations")}><DestinationRows automation={automation} names={latest.facts.outside} onEnter={enter} /></Fact>}
      {latest.facts.coordinator && <Fact name={t("band.coordinator")}><span data-automation-coordinator-access>{t("band.coordinatorNote")}</span></Fact>}
      <DirectEffects version={latest} />
      {intents.length > 0 && <Fact name={t("band.tried")}>{intents.map((operation, at) => <IntentLine key={at} operation={operation} automation={automation} />)}</Fact>}
    </SummaryGrid>
    {enable}
  </BandFrame>;
}

function AboutPane({ automation, destinationsAbove, onDeleted }: {
  automation: Automation; destinationsAbove: boolean; onDeleted?: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const version = automation.live ?? automation.latest;
  const { facts, docs } = version;
  const [senders, setSenders] = useState(false);
  const notes = whenNotes(t, facts.when);
  const isSignal = facts.when.on[0]?.event === "signal";
  const busiest = automation.enabled && !automation.awaitingEnable ? automation.week.busiestDay : 0;
  const ai = aiPills(t, facts);
  const limits = limitItems(t, facts);
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const direct = automation.live && outsideEffects(version).length > 0;
  const renderPills = (items: string[]) => items.length > 0 && <div className="mt-1 flex flex-wrap gap-2">
    {items.map((text, index) => <Tag key={index} className="min-w-0 max-w-full whitespace-normal wrap-break-word">{text}</Tag>)}
  </div>;

  const stages: { key: string; title: string; icon: IconName; content: ReactNode; below?: ReactNode }[] = [
    { key: "start", title: t("about.when"), icon: "activity",
      content: <>
        <p className="m-0 font-medium">{whenText(t, facts.when, facts.limits.timezone)}</p>
        {automation.enabled && next && <p data-automation-next className="m-0 text-muted">{t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}</p>}
        {notes.length > 0 && <p className="m-0 text-xs text-muted">{notes.join(t("join"))}</p>}
        {isSignal && <Button variant="ref" size="note" data-automation-senders aria-expanded={senders} className="touch-target items-baseline [--touch-room-y:--spacing(4)]"
          onClick={() => setSenders(!senders)}>{t(automation.hook.exists ? "about.hookDetails" : "about.cliDetails")}<InlineDisclosureMark open={senders} /></Button>}
      </>,
      // Its commands need the whole width.
      below: isSignal && <DisclosureBody open={senders} release><div className="pt-2"><Sender automation={automation} /></div></DisclosureBody> },
    ...(docs.condition || ai.condition.length > 0 ? [{ key: "condition", title: t("about.condition"), icon: "check" as const, content: <>
      {docs.condition && <ProgramText doc={docs.condition} />}
      {renderPills(ai.condition)}
    </> }] : []),
    { key: "run", title: t("about.run"), icon: "code", content: <>
      <ProgramText doc={docs.run} />
      {renderPills(ai.run)}
      {direct && <SummaryGrid stackOnNarrow className="mb-0 mt-2 border-t border-line pt-2 text-sm"><DirectEffects version={version} /></SummaryGrid>}
    </> },
    ...(!destinationsAbove && facts.outside.length ? [{ key: "destinations", title: t("about.destinations"), icon: "arrowRight" as const,
      content: <DestinationRows automation={automation} names={facts.outside} /> }] : []),
  ];
  return <div data-automation-about>
    {automation.builtin && <div className="mb-3 space-y-1 text-sm text-muted">
      <p className="m-0">{builtinAbout(t, automation.builtin)}</p>
      {[automation.live, automation.latest].some(each => each && each.savedBy.kind !== "system") && <p className="m-0">{t("builtin.changed")}</p>}
    </div>}
    <ol data-automation-flow role="list" className="m-0 grid list-none grid-cols-[max-content_minmax(0,1fr)] gap-x-3 p-0">
      {stages.map(({ key, icon, title, content, below }, index) => <li key={key} data-automation-stage={key}
        className={cn("col-span-2 grid grid-cols-subgrid items-baseline py-2 text-sm last:pb-0", index > 0 && "border-t border-line")}>
        <h3 className="m-0 flex items-baseline gap-1.5 text-sm font-semibold text-ink">
          <CapCentred><Icon name={icon} aria-hidden="true" className="size-3.5 text-muted" /></CapCentred>{title}
        </h3>
        <div className="min-w-0">{content}</div>
        {below && <div className="col-span-2 min-w-0">{below}</div>}
      </li>)}
    </ol>
    {ai.other.length > 0 && <Section data-automation-ai title={t("about.ai")}>{renderPills(ai.other)}</Section>}
    <AutomationStatsSection automation={automation} />
    <MadeTasksSection automationId={automation.id} />
    <Section data-automation-limits title={t("about.limits")}>
      <SummaryGrid className="my-0 grid-cols-[minmax(--spacing(24),max-content)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm narrow:grid-cols-[minmax(--spacing(20),max-content)_minmax(0,1fr)]">
        {limits.map(item => <Fact key={item.key} name={item.label}>
          {item.value}
          {item.key === "perDay" && busiest > 0 && busiest >= facts.limits.perDay * 0.8 &&
            <span className="text-muted">{t("join")}{t("about.nearLimit", { count: busiest })}</span>}
        </Fact>)}
      </SummaryGrid>
    </Section>
    <EditApprovalSection automation={automation} />
    <ProgramSpecs docs={docs} />
    <DeleteSection automation={automation} onDeleted={onDeleted} />
  </div>;
}

function AutomationStatsSection({ automation }: { automation: Automation }) {
  const { stats, lastRun, week } = automation;
  const { t, i18n } = useTranslation("automations");
  const { t: treeT } = useTranslation("tree");
  if (!stats) return null;
  const figures = [
    ["calls", t("list.runs", { count: stats.calls })],
    ["weekFailed", t("list.runs", { count: week.failed })],
    ["lastRun", lastRun ? formatLogTime(lastRun.at, i18n.language) : "—"],
    ["duration", statsDurationText(stats.durationMs, t, treeT)],
    // One that asks no AI has no tokens to speak of.
    ...stats.tokens > 0 || (automation.live ?? automation.latest).facts.ai.length > 0 ? [["tokens", stats.tokens > 0 ? tokenText(stats.tokens) : "—"] as const] : [],
  ] as const;
  return <Section data-automation-stats title={t("about.stats")}>
    {stats.calls === 0 ? <p className="m-0 text-sm text-muted">{t("stats.none")}</p>
      : <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(--spacing(24),1fr))] gap-x-4 gap-y-3">
        {figures.map(([key, value]) => <div key={key} className="min-w-0">
          <dt className="text-xs text-muted">{t(`stats.${key}`)}</dt>
          <dd data-automation-stat={key} className={cn("m-0 mt-0.5 text-sm font-semibold tabular-nums", key === "weekFailed" && week.failed > 0 ? "text-error" : "text-ink")}>{value}</dd>
        </div>)}
      </dl>}
  </Section>;
}

function EditApprovalSection({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const projects = useProjects();
  const saved: AutomationApprovalSettingInput = automation.editApproval.setting ?? "inherit";
  const choices = approvalChoices(t, automation.editApproval.inherited, projects);
  const labelOf = (value: AutomationApprovalSettingInput) => choices.find(([key]) => key === value)?.[1] ?? value;
  const act = useAutomationAct({ errorToast: false });
  const busy = useAutomationBusy(automation.id);
  const writeDisabled = useWriteDisabled();
  const [pending, setPending] = useState<AutomationApprovalSettingInput | null>(null);
  const id = `automation-approval-${automation.id}`;
  return <section data-automation-approval data-edit-approval={automation.editApproval.effective} data-edit-approval-setting={saved}
    className={cn(SECTION, "flex flex-wrap items-center justify-between gap-x-3 gap-y-1")}>
    {/* A value that no longer fits beside the whole name takes its own line, so the name keeps to one with its mark. */}
    <span className="flex-auto text-sm wrap-normal">
      <label htmlFor={id}>{t("approval.rowLabel")}</label>{"\u00a0"}
      <CapCentred><HelpTip label={t("approval.help.label")} heading={t("approval.rowLabel")} trigger={{ "data-automation-approval-help": true }}
        align="start" sideOffset={12} className="w-80">
        <p className="m-0 mt-1">{t("approval.help.lead")}</p>
        <dl className="m-0 mt-2 flex flex-col gap-2">
          {choices.map(([value, label]) => <div key={value}>
            <dt className="font-medium">{label}</dt><dd className="m-0 text-muted">{t(`approval.help.${value}`)}</dd>
          </div>)}
        </dl>
      </HelpTip></CapCentred>
    </span>
    <NativeSelect id={id} value={saved} disabled={writeDisabled || busy} className="min-w-0 max-w-full flex-none text-sm"
      onChange={event => {
        const next = event.target.value as AutomationApprovalSettingInput;
        if (next === saved) return;
        act.reset();
        setPending(next);
      }}>
      {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </NativeSelect>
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
  </section>;
}

function MadeTasksSection({ automationId }: { automationId: string }) {
  const { t } = useTranslation("automations");
  const tasks = useMadeTasksByAutomation(automationId);
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  const rows = (some: Task[]) => <ul className="m-0 list-none p-0">{some.map(task => <MadeTaskItem key={task.id} task={task} />)}</ul>;
  const rest = tasks.slice(5);
  return <Section data-automation-made-tasks title={t("about.madeTasks", { count: tasks.length })}>
    {rows(tasks.slice(0, 5))}
    {rest.length > 0 && <>
      <DisclosureBody open={open} release><div className="border-t border-line">{rows(rest)}</div></DisclosureBody>
      <MoreLine open={open} onClick={() => setOpen(!open)} label={open ? t("inbox.widgets.collapse", { ns: "ui" }) : t("inbox.widgets.more", { ns: "ui", n: rest.length })} />
    </>}
  </Section>;
}

function MadeTaskItem({ task }: { task: Task }) {
  const { anchor, trigger, card } = useTaskCardOn<HTMLButtonElement>(task.id, () => followTask(task.id), { opens: true });
  return <li className="border-b border-line last:border-b-0">
    <button ref={anchor} type="button" data-automation-made-task={task.id}
      className="hang row-lit flex min-h-(--control) items-center gap-2 py-1 text-start text-sm narrow:min-h-11"
      {...trigger}>
      <TaskId id={task.id} className="flex-none text-xs text-muted tabular-nums" />
      <span dir="auto" className="min-w-0 flex-1 truncate">{task.title}</span>
      <TaskLabel task={task} data-automation-made-task-state />
      <Icon name="right" className="size-3 flex-none text-muted" />
    </button>
    {card}
  </li>;
}

function DirectEffects({ version }: { version: Version }) {
  const { t } = useTranslation("automations");
  const effects = outsideEffects(version);
  if (!effects.length) return null;
  return <Fact name={t("band.direct")}>
    {effects.map((effect, at) => <p key={at} className="m-0">{t(`effect.${effect.kind}`)}{effect.text && <>{t("colon")}{effect.text}</>}</p>)}
    <p className="m-0 text-xs text-muted">{t("band.directNote")}</p>
  </Fact>;
}

/** What a function does: its first sentence, and the rest of its author's words a press away. */
function ProgramText({ doc }: { doc: Doc }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  return <div className="text-sm">
    <div dir="auto" className="font-medium"><MarkdownBody variant="note" text={doc.summary} task={null} onFollow={followTask} /></div>
    {doc.body && <>
      <Button variant="ref" size="note" data-automation-more aria-expanded={open} className="touch-target items-baseline [--touch-room-y:--spacing(4)]"
        onClick={() => setOpen(!open)}>{t("about.readOn")}<InlineDisclosureMark open={open} /></Button>
      <DisclosureBody open={open}><div dir="auto" className="text-muted"><MarkdownBody variant="note" text={doc.body} task={null} onFollow={followTask} /></div></DisclosureBody>
    </>}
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

type LogFilter = "ran" | "failed" | "all";

function LogPane({ automation, onShowChanges }: { automation: Automation; onShowChanges: (run: number) => void }) {
  const { t } = useTranslation("automations");
  const runs = useAutomationRuns(automation.id);
  useReadResults(automation);
  const focused = useFocusedRun(state => state?.id === automation.id ? state.number : null);
  const [highlighted, setHighlighted] = useState<number | null>(focused);
  const [filter, setFilter] = useState<LogFilter>("ran");
  const facts = (automation.live ?? automation.latest).facts;
  const all = runs.data?.runs ?? [];
  const ran = all.filter(run => run.state !== "skipped");
  const failed = all.filter(run => run.state === "failed");
  const skippedCount = all.length - ran.length;
  const sum = (items: readonly Run[]) => items.reduce((total, run) => total + runWeight(run), 0);
  const target = focused ?? highlighted;
  // If a specific skipped run is focused or there are only skipped runs, show all so nothing looks empty.
  const effective: LogFilter = target !== null && all.some(run => run.number === target && run.state === "skipped")
    ? "all" : filter === "ran" && ran.length === 0 && skippedCount > 0 ? "all" : filter;
  const shown = effective === "failed" ? failed : effective === "ran" ? ran : all;
  useEffect(() => {
    setHighlighted(focused);
  }, [automation.id]);
  useEffect(() => {
    if (focused !== null) {
      setHighlighted(focused);
      if (runs.data) clearFocusedRun();
    }
  }, [focused, runs.data]);
  return <div data-automation-runs>
    {automation.pendingSignal && <p data-automation-pending className="m-0 mb-2 text-sm text-muted">{t("runs.pending", { count: automation.pendingSignal.count })}</p>}
    {runs.data && all.length > 0 && (skippedCount > 0 || failed.length > 0) && <Seg label={t("filter.stage.result")} value={effective}
      className="mb-2" onChange={setFilter}
      disabled={([["ran", ran.length], ["failed", failed.length]] as const).filter(([, n]) => n === 0).map(([k]) => k)}
      items={([["ran", sum(ran)], ["failed", sum(failed)], ["all", sum(all)]] as const).map(([key, count]) => [key, t("runs.filterCount", { label: t(`filter.result.${key}`), count })] as const)} />}
    {runs.error && !runs.data ? <ReadFailure what={t("runs.failed")} error={runs.error} retry={() => runs.refetch()} />
      : !runs.data ? <PendingRegion pending shape="reports" />
      : !all.length ? <Message tone="empty" size="line" title={t("runs.empty")} />
      : !shown.length ? <Message tone="empty" size="line" title={t("runs.emptyFiltered")} />
      : <RunDays runs={shown} row={run => <RunRow automation={automation.id} run={run} facts={facts} autoOpen={target === run.number} onShowChanges={onShowChanges} />} />}
    {runs.data && (runs.data.more || shown.length === all.length && (automation.stats?.calls ?? 0) > sum(all.filter(run => run.kind === "real"))) &&
      <p data-automation-runs-end={runs.data.more ? "more" : "gone"} className="m-0 mt-3 text-xs text-muted">{runs.data.more ? t("runs.latestOnly", { count: all.length }) : t("runs.oldGone")}</p>}
  </div>;
}

function CodePane({ automation }: { automation: Automation }) {
  const { t, i18n } = useTranslation("automations");
  const { latest, live } = automation;
  const [version, setVersion] = useState<string | null>(null);
  const [file, setFile] = useState("main.ts");
  const [compare, setCompare] = useState(false);
  const versions = useAutomationVersions(automation);
  const shown = versions.data?.find(each => each.digest === version)
    ?? versions.data?.find(each => each.digest === latest.digest);
  const digest = shown?.digest ?? version ?? latest.digest;
  const baseline = live?.digest !== digest ? live?.digest : undefined;
  const switchable = shown && digest !== latest.digest && digest !== live?.digest;
  const files = useVersionFiles(automation.id, digest, true);
  const act = useAutomationAct({ errorToast: false });
  const writeDisabled = useWriteDisabled(), busy = useAutomationBusy(automation.id);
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
          className="min-w-0 text-sm"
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
        {shown && <span data-version-saved className="text-xs text-muted tabular-nums">{[
          `${formatCalendarDate(Date.parse(shown.savedAt), now, i18n.language)} ${formatClock(shown.savedAt)}`,
          ...shown.builtin ? [t("builtin.savedBy")] : automation.builtin ? [t("builtin.edited")] : [],
        ].join(t("join"))}</span>}
        {(baseline || switchable) && <div className="ml-auto flex flex-none gap-2">
          {baseline && <Button variant="outline" data-automation-compare aria-expanded={compare} aria-label={t("code.compareLive")} title={t("code.compareLive")}
            onClick={() => setCompare(!compare)}>{t("code.compare")}<DisclosureChevron open={compare} /></Button>}
          {switchable && <Button variant="outline" data-automation-switch
            disabled={writeDisabled || busy} onClick={() => { act.reset(); setSwitching(true); }}>{t("code.switchTo")}</Button>}
        </div>}
        {shown?.change && <p data-version-change className="m-0 basis-full text-sm text-muted">{t("code.change", { text: shown.change })}</p>}
        {switching && shown && <ChangeReasonDialog title={t("code.switchTitle", { number: shown.number })} confirmLabel={t("code.switch")}
          cancelLabel={t("cancel")} pending={busy} error={act.error ? problemText(act.error) : undefined}
          confirmData={{ "data-automation-switch-yes": "" }} onCancel={() => setSwitching(false)}
          onConfirm={reason => act.mutate({ act: "switch", automation, version: digest, reason }, { onSuccess: () => setSwitching(false) })} />}
      </div>}
    {baseline && <DisclosureBody open={compare} release>
      <div className="mb-3"><VersionDiff id={automation.id} before={baseline} after={digest} /></div>
    </DisclosureBody>}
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
