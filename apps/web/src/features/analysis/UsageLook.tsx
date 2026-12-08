import { memo } from "react";
import { tokenStep } from "@/domain/tokens";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { dayLabel, daysBetween, delta, format, numberText, share, shareDelta, shareOf, tokenColumn, unitOf as unitWord, type Kind } from "./format";
import { BreakdownSection, BreakdownTable, cell, head, headWithUnit } from "./BreakdownTable";
import { useFinishedParts, type Open } from "./TasksLook";
import { BarChart, binsKey, ChartGroup, DayAxis, inSpanOf, Lead, Leads, lineTop, Parts, Row, RowName, spanMost, useLineLabel, useScale, type DayList, type RowSay } from "./rows";
import { ChartHead, Compare, Num, Rule, RuleCard, Rules, rowName, Value, useChoices, type UsageGroup } from "./parts";
import { analysisRecordStart, analysisTokenTotal, isAnalysisTallyBy } from "@alpacawork/contract/analysis";
import type { ListValue, TasksView, UsageBreakdownView, UsageCounts, UsageView } from "./contract";
import type { Span } from "./place";
import { useUsageBreakdown, useNear } from "./data";
import { useViewStore } from "@/state/view-store";
import { CallsControls, callsSay, useCalls } from "./Calls";
import { LaunchControls, launchesParts, launchesSay, useLaunches, type LaunchAnswers } from "./Launches";

type Days = { from: string; to: string };
const HOUR = 3_600_000;

const tokens = (counts: UsageCounts) => analysisTokenTotal(counts.tokens);
const wasted = ({ wasted: { stopped, stalled } }: UsageCounts) => stopped + stalled;
const wastedShare = (counts: UsageCounts) => tokens(counts) ? wasted(counts) / tokens(counts) : null;
const WASTED_TREND = "var(--wasted-trend)";
/** Each value of the AI's use: how it is read from the counts, how it is written, and its list. */
const VALUES = {
  output: { read: (c: UsageCounts) => c.tokens.output, kind: "tokens" },
  input: { read: (c: UsageCounts) => c.tokens.input, kind: "tokens" },
  cache: { read: (c: UsageCounts) => c.tokens.cache, kind: "tokens" },
  runMs: { read: (c: UsageCounts) => c.runMs, kind: "hours" },
  launches: { read: (c: UsageCounts) => c.launches, kind: "times" },
  newConversations: { read: (c: UsageCounts) => c.newConversations, kind: "times" },
} as const satisfies Record<string, { read: (c: UsageCounts) => number; kind: Kind }>;
type ValueKey = keyof typeof VALUES;

/**
 * What the AI spent in the span, the tasks still at work included. Four numbers lead (tokens, run time, launches, and
 * the finished tasks they went to), each against the span before and the whole record. Then the finished tasks and every
 * value as a row on the same days, then the same broken down. Skills, tools and MCP are counted from the day counting
 * began: the days before it lie hatched.
 */
export const UsageLook = memo(function UsageLook({ view, span, root, tasks, days, open, zone, series, live = true }: {
  view: UsageView; span: Span; root: HTMLElement | null; tasks: TasksView | null; days: Days; open: Open; zone: string;
  /** The launches by model or effort: the whole record under the filter, without it, and the span under it. */
  series: LaunchAnswers;
  /** False in the face's stand-in (FaceSkeleton): nothing more is read. */
  live?: boolean;
}) {
  const { t } = useTranslation("analysis");
  const bucket = useChoices(state => state.bucket);
  const length = daysBetween(days.from, days.to);
  const now = view.counts.value, before = view.counts.previous;
  const whole = analysisRecordStart(view.head) === days.from && view.head.today === days.to;
  const ever = whole ? null : view.ever, taskEver = whole ? null : tasks?.ever ?? null;
  const finished = tasks?.counts.value ?? null;

  const leads = <Leads>
    <Lead name={t("usage.tokens")} value={<Value big kind="tokens" value={tokens(now)} onOpen={() => open({ set: "used", value: "tokens" })} />}
      note={now.tokens.cache > 0 && t("usage.cacheWithin", { value: format("tokens", now.tokens.cache) })}
      compare={<Compare kind="tokens" value={tokens(now)} previous={before ? tokens(before) : null} length={length} />}
      ever={ever && format("tokens", tokens(ever))} />
    <Lead name={t("usage.runMs")} value={<Value big kind="hours" value={now.runMs} onOpen={() => open({ set: "used", value: "runMs" })} />}
      compare={<Compare kind="hours" value={now.runMs} previous={before?.runMs ?? null} length={length} />}
      ever={ever && format("hours", ever.runMs)} />
    <Lead name={t("usage.launches")} value={<Value big kind="times" value={now.launches} onOpen={() => open({ set: "used", value: "launches" })} />}
      compare={<Compare kind="times" value={now.launches} previous={before?.launches ?? null} length={length} />}
      ever={ever && format("times", ever.launches)} />
    {finished && <Lead name={t("tasks.finished")} value={<Value big kind="tasks" value={finished.finished} onOpen={() => open({ set: "finished", value: null })} />}
      compare={<Compare kind="tasks" value={finished.finished} previous={tasks?.counts.previous?.finished ?? null} length={length} />}
      ever={taskEver && format("tasks", taskEver.counts.finished)} />}
  </Leads>;

  const points = view.series?.points ?? [], today = view.head.today;
  const launches = useLaunches(points, view, series, span, bucket, live);
  const calls = useCalls(points, view, span, bucket, live);
  const taskSeries = tasks?.series?.points;
  const taskPoints = taskSeries?.length === points.length ? taskSeries : null;
  // Amounts a bin: the token total (output, input and cache), run time and launches; and the finished tasks they went to.
  // The launches are the series' (under its filter) where they stand on the same bins, the use's otherwise.
  const amount = { tokens: (i: number) => tokens(points[i]!.counts), runMs: (i: number) => points[i]!.counts.runMs,
    launches: (i: number) => launches.ready ? launches.total(i) : points[i]!.counts.launches };
  type Amount = keyof typeof amount;
  const kinds: Record<Amount, Kind> = { tokens: "tokens", runMs: "hours", launches: "times" };
  const finishedOn = (i: number) => taskPoints?.[i]?.counts.finished ?? 0;
  const steady = (i: number) => finishedOn(i) >= 10;
  // Each amount per finished task, a bin, made once: a day's legend and every day's room read it by the bin.
  const perEach = (key: Amount) => points.map((_, i) => taskPoints && finishedOn(i) ? amount[key](i) / finishedOn(i) : null);
  const per = { tokens: perEach("tokens"), runMs: perEach("runMs"), launches: perEach("launches") };
  const perFinished = (key: Amount) => per[key];
  const unitOf = (kind: Kind, top: number): [number, string, boolean] => {
    const step = kind === "tokens" ? tokenStep(top) : null;
    return kind === "hours" ? [HOUR, t("unit.hours"), false] : step ? [step.at, step.unit, false] : [1, kind === "times" ? unitWord("times") : "", true];
  };
  // Both scales are the chosen span's: a larger bin or point outside it is cut at the top, and marked so.
  const inSpan = inSpanOf(points, days);
  const largest = (key: Amount) => spanMost(points, days, amount[key]);
  const scaleArgs = (key: Amount) => { const [unit, name, wholeOnly] = unitOf(kinds[key], largest(key)); return [largest(key), unit, name, wholeOnly] as const; };
  const scales = {
    finished: useScale(spanMost(points, days, finishedOn), 1, unitWord("tasks"), true),
    tokens: useScale(...scaleArgs("tokens")), runMs: useScale(...scaleArgs("runMs")), launches: useScale(...scaleArgs("launches")),
    calls: useScale(spanMost(points, days, i => calls.series?.[i]?.calls ?? 0), 1, unitWord("times"), true),
  };
  // Skills, tools and MCP are counted from a day on: a span wholly before it has no record of them. Until the answer
  // comes, neither is said.
  const callsBefore = calls.answered && (!calls.since || days.to < calls.since);
  const callsSince = calls.since ? points.findIndex(point => point.to >= calls.since!) : -1;
  const lineLabel = useLineLabel();
  const overlay = (key: Amount) => { const values = perFinished(key), top = lineTop(values, steady, inSpan);
    return { values, top, label: lineLabel(kinds[key] as "tokens" | "hours" | "times", top), faint: (i: number) => !steady(i) }; };
  // Launches filtered to a model or an effort are not the launches of the tasks finished: no line over them.
  const overlays = taskPoints ? { tokens: overlay("tokens"), runMs: overlay("runMs"), launches: launches.shownFiltered ? undefined : overlay("launches") } : null;
  const shares = points.map(point => wastedShare(point.counts));
  const percentages = shares.map(value => value === null ? null : value * 100);
  const shareTop = Math.max(1, Math.min(100, lineTop(percentages, () => true, inSpan)));
  const shareLine = { name: t("line.wastedShare"), color: WASTED_TREND };
  const shareOverlay = { values: percentages, top: shareTop, label: `${numberText(shareTop)}%`, color: shareLine.color };
  const tokenParts = [
    { color: "", name: t("usage.output"), value: "output", read: VALUES.output.read },
    { color: "", name: t("usage.input"), value: "input", read: VALUES.input.read },
    { color: "", name: t("usage.cache"), value: "cache", read: VALUES.cache.read },
  ] as const;
  const wasteParts = [
    { color: "bg-stopped-part", name: t("outcome.stopped"), value: "wastedStopped", read: (c: UsageCounts) => c.wasted.stopped },
    { color: "bg-turn", name: t("usage.wastedStalled"), value: "wastedStalled", read: (c: UsageCounts) => c.wasted.stalled },
  ] as const;
  const finishedParts = useFinishedParts();
  const onBin = (set: Parameters<Open>[0]["set"], value: Parameters<Open>[0]["value"]) => (bin: { from: string; to: string }) => ({ set, value, from: bin.from, to: bin.to });
  const finishedBase = (i: number) => t("window.finished", { count: finishedOn(i) });
  const perLine = (key: Amount) => overlays ? { name: t("line.perFinished"), base: finishedBase,
    value: (i: number) => { const v = perFinished(key)[i]; return v === null || v === undefined ? "—" : format(kinds[key], v); } } : undefined;
  const tokenPerLine = perLine("tokens");
  const first = taskPoints ? 1 : 0;
  const say: RowSay[] = [
    ...taskPoints ? [{ name: t("tasks.finished"), total: (i: number) => format("tasks", finishedOn(i)), list: onBin("finished", null),
      parts: (i: number) => finishedParts(taskPoints[i]!.counts) }] : [],
    { name: t("usage.tokens"), total: i => format("tokens", amount.tokens(i)), list: onBin("used", "tokens"),
      line: [...tokenPerLine ? [tokenPerLine] : [], { ...shareLine, value: i => share(shares[i]!) }],
      parts: i => [...tokenParts, ...wasteParts].map(({ color, name, value, read }) => {
        const amount = read(points[i]!.counts);
        return { color, name, value: format("tokens", amount), list: amount ? onBin("used", value) : undefined };
      }) },
    { name: t("usage.runMs"), total: i => format("hours", amount.runMs(i)), list: onBin("used", "runMs"), line: perLine("runMs") },
    launchesSay(launches, t("usage.launches"), launches.shownFiltered ? undefined : perLine("launches"), launches.shownFiltered ? undefined
      : i => [{ color: "", name: t("usage.newConversations"), value: format("times", points[i]!.counts.newConversations),
        list: points[i]!.counts.newConversations ? onBin("used", "newConversations") : undefined }], i => points[i]!.counts.launches),

    callsSay(calls, t("chart.notCounted")),
  ];
  // The span's amounts per finished task on the left, against the span before.
  const spanPer = (value: number, base: number | undefined) => base ? value / base : null;
  const perNow = (key: "tokens" | "runMs" | "launches") => spanPer(key === "tokens" ? tokens(now) : now[key], finished?.finished);
  const perBefore = (key: "tokens" | "runMs" | "launches") => before ? spanPer(key === "tokens" ? tokens(before) : before[key], tasks?.counts.previous?.finished) : null;
  const lineValue = (written: string) => <><b className="font-semibold tabular-nums">{written}</b><i aria-hidden className="inline-block size-3 flex-none" /></>;
  const perEntry = (key: "tokens" | "runMs" | "launches") => {
    const value = perNow(key), previous = perBefore(key);
    return taskPoints ? { name: t("line.perFinished"), value: lineValue(value === null ? "—" : format(kinds[key], value)),
      gap: value !== null && previous !== null ? <span className="text-muted">{delta(kinds[key], value, previous)}</span> : null } : undefined;
  };
  // A part of a row's whole on the left: its number, and (when there are any) its tasks, opened from anywhere on its line.
  const part = (kind: Kind, value: number, list: Parameters<Open>[0]) => ({ value: <Value small kind={kind} value={value} />, onOpen: value ? () => open(list) : undefined });
  const spanTokenParts = (parts: readonly (typeof tokenParts[number] | typeof wasteParts[number])[]) =>
    parts.map(({ color, name, value, read }) => ({ color, name, ...part("tokens", read(now), { set: "used", value }) }));
  const currentShare = wastedShare(now);
  const openDay = (list: DayList) => open({ set: list.set, value: list.value, group: list.group ?? null, member: list.member ?? null, days: { from: list.from, to: list.to }, filter: list.filter ?? null });
  const rows = <ChartGroup bins={points} span={days} today={today} bucket={bucket} rows={say} open={openDay}>
    <div key={binsKey(points)}>
      {/* Each row's number is a lead's above: the span before is said there, not again here. */}
      {taskPoints && finished && <Row row={0} className="border-t-0" left={<>
        <Num className="" label={t("tasks.finished")} kind="tasks" value={finished.finished} previous={null} length={length}
          onOpen={() => open({ set: "finished", value: null })} />
        <Parts items={[
          { color: "bg-done", name: t("outcome.passed"), ...part("tasks", finished.passed, { set: "passed", value: "lead" }) },
          { color: "bg-reworked", name: t("outcome.reworked"), ...part("tasks", finished.reworked, { set: "reworked", value: "lead" }) },
          { color: "bg-stopped-part", name: t("outcome.stopped"), ...part("tasks", finished.stopped, { set: "stopped", value: null }) }]} />
      </>}>
        <BarChart row={0} height="h-22 narrow:h-18" scale={scales.finished} grow
          values={i => [["bg-done", taskPoints[i]!.counts.passed, 0], ["bg-reworked", taskPoints[i]!.counts.reworked, 1], ["bg-stopped-part", taskPoints[i]!.counts.stopped, 2]]} />
        <DayAxis />
      </Row>}
      <Row row={first} className={first ? undefined : "border-t-0"} left={<>
        <Num className="" label={t("usage.tokens")} kind="tokens" value={tokens(now)} previous={null} length={length}
          onOpen={() => open({ set: "used", value: "tokens" })} />
        <Parts items={spanTokenParts(tokenParts)} line={perEntry("tokens")} />
        <div className="mt-2"><Parts items={spanTokenParts(wasteParts)} line={{ ...shareLine,
          value: lineValue(share(currentShare)), gap: <span className="text-muted">{shareDelta(currentShare, before ? wastedShare(before) : null)}</span> }} /></div>
      </>}>
        <BarChart row={first} height="h-56 narrow:h-28" scale={scales.tokens} tone="working" grow
          overlay={[...overlays ? [overlays.tokens] : [], shareOverlay]} values={i => {
            const counts = points[i]!.counts;
            return [...wasteParts.map(({ color, read }, at): [string, number, number] => [color, read(counts), tokenParts.length + at]),
              ["", tokens(counts) - wasted(counts)]];
          }} />
      </Row>
      <Row row={first + 1} left={<>
        <Num className="" label={t("usage.runMs")} kind="hours" value={now.runMs} previous={null} length={length}
          onOpen={() => open({ set: "used", value: "runMs" })} />
        <Parts line={perEntry("runMs")} />
      </>}>
        <BarChart row={first + 1} height="h-20 narrow:h-16" scale={scales.runMs} tone="working" grow overlay={overlays?.runMs} values={i => [["", amount.runMs(i)]]} />
      </Row>
      <Row row={first + 2} left={<>
        {/* While a filter's numbers come, those it replaces stand faint; the choices above them stay in reach. */}
        <div className={cn("transition-opacity duration-(--motion-base)", !launches.current && "opacity-50")}>
          <Num className="" label={t("usage.launches")} kind="times" value={launches.shownFiltered ? launches.spanTotal ?? now.launches : now.launches} previous={null} length={length}
            onOpen={() => open({ set: "used", value: "launches", filter: launches.shown.spanFilter })} />
        </div>
        <LaunchControls launches={launches} />
        <div className={cn("transition-opacity duration-(--motion-base)", !launches.current && "opacity-50")}><Parts items={[...launchesParts(launches, open), ...launches.shownFiltered ? [] : [{ color: "", name: t("usage.newConversations"),
          ...part("times", now.newConversations, { set: "used", value: "newConversations" }),
          share: shareOf(now.newConversations, now.launches) }]]}
          line={launches.shownFiltered ? undefined : perEntry("launches")} /></div>
      </>}>
        {/* Each bin's launches stacked by model or effort, the most used at the foot; in one colour where the series does
            not stand on the same bins. */}
        <div className={cn("transition-opacity duration-(--motion-base)", !launches.current && "opacity-50")}>
          <BarChart row={first + 2} height="h-30 narrow:h-24" scale={scales.launches} tone={launches.ready ? undefined : "working"} grow overlay={overlays?.launches}
            values={i => launches.ready ? launches.parts(i).map(({ part, value }, at) => [part.color, value, at] as [string, number, number]) : [["", amount.launches(i)]]} />
        </div>
      </Row>
      <Row row={first + 3} left={<>
        <div className={cn("transition-opacity duration-(--motion-base)", !calls.current && "opacity-50")}>
          {!calls.answered ? <RowName>{calls.name}</RowName>
            : callsBefore ? <><RowName>{calls.name}</RowName><p className="mt-1 text-soft">{t("usage.none")}</p></>
            : <Num className="" label={calls.name} kind="times" value={calls.total} previous={calls.previous} length={length}
              onOpen={() => open({ set: "used", value: "calls", group: calls.by, member: null })} />}
          {calls.answered && !callsBefore && calls.since && <p className="mt-1 text-xs text-soft">{t("breakdown.since", { date: dayLabel(calls.since) })}</p>}
        </div>
        <CallsControls calls={calls} />
        <div className={cn("transition-opacity duration-(--motion-base)", !calls.current && "opacity-50")}><Parts items={calls.spanParts(open)} /></div>
      </>}>
        {/* Each bin's count stacked by name, the most counted at the foot; the days before counting began hatched. */}
        <div className={cn("transition-opacity duration-(--motion-base)", !calls.current && "opacity-50")}>
          <BarChart row={first + 3} height="h-30 narrow:h-24" scale={scales.calls} uncounted={i => !!calls.series && calls.series[i] === null}
            partial={i => !!calls.since && points[i]!.from < calls.since && points[i]!.to >= calls.since}
            values={i => calls.parts(i).map(({ part, value }, at) => [part.color, value, at] as [string, number, number])} />
        </div>
        <DayAxis strong={callsSince >= 0 && calls.since ? { at: callsSince, day: calls.since } : null} />
      </Row>
    </div>
  </ChartGroup>;

  return <>
    {leads}
    <ChartHead />
    {rows}
    <UsageBreakdown span={span} root={root} days={days} open={open} />
    {/* Every name the look shows, in cards in the order the rows show them. */}
    <Rules>
      <RuleCard><Rule name={t("def.tokensName")}>{t("def.tokensText")}{now.tokensUnknown > 0 && <p>{t("def.tokensUnknown", { count: now.tokensUnknown })}</p>}</Rule>
        <Rule name={t("usage.output")}>{t("def.outputText")}</Rule>
        <Rule name={t("def.inputName")}>{t("def.inputText")}</Rule>
        <Rule name={t("usage.cache")}>{t("def.cacheText")}</Rule>
        <Rule name={t("usage.wasted")}>{t("def.wastedTokensText")}</Rule>
        <Rule name={t("line.wastedShare")}>{t("def.wastedShareText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("def.runName")}>{t("def.runText")}</Rule>
        <Rule name={t("def.launchName")}>{t("def.launchText")}</Rule>
        <Rule name={t("def.conversationName")}>{t("def.conversationText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("def.finishedName")}>{t("def.finishedTasksText")}</Rule>
        <Rule name={t("def.perFinishedName")}>{t("def.perFinishedText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("usage.tasks")}>{t("def.usedTasksText")}</Rule>
        <Rule name={t("def.skillName")}>{t("def.skillText")}</Rule>
        <Rule name={t("def.toolName")}>{t("def.toolText")}</Rule>
        <Rule name={t("usage.by.mcp")}>{t("def.mcpText")}</Rule>
        <Rule name={t("usage.calls")}>{t("def.callsText")}</Rule>
        {calls.since && <Rule name={t("def.sinceName")}>{t("def.sinceText", { date: dayLabel(calls.since) })}</Rule>}</RuleCard>
      <RuleCard><Rule name={t("def.everName")}>{t("def.everText")}</Rule>
        <Rule name={t("def.dayName")}>{zone}</Rule></RuleCard>
    </Rules>
  </>;
});

/**
 * The AI's use broken down, as a table for every axis (the rows above carry the days), read on its own when it comes
 * near the screen (after the numbers above it), so choosing another breakdown waits for this part alone. Skills, tools
 * and MCP are counted from the day counting began (`since`): a span wholly before it has no record, and no table.
 */
function UsageBreakdown({ span, root, days, open }: { span: Span; root: HTMLElement | null; days: Days; open: Open }) {
  const { t } = useTranslation("analysis");
  const { bucket, usageGroup } = useChoices();
  const project = useViewStore(state => state.project);
  const [near, wanted] = useNear(root);
  const read = useUsageBreakdown(project, span, bucket, usageGroup, wanted);
  return <BreakdownSection near={near} group={usageGroup} read={read}
    items={(["model", "agent", "skill", "tool", "mcp"] as const).map(key => [key, t(`usage.by.${key}`)] as const)}
    choose={usageGroup => useChoices.getState().choose({ usageGroup, all: false })}>
    {({ breakdown }) => usageTable(breakdown, usageGroup, days.to, open, t)}
  </BreakdownSection>;
}

function usageTable({ by, rows, since }: UsageBreakdownView["breakdown"], group: UsageGroup, to: string, open: Open, t: (key: string) => string) {
  const counted = isAnalysisTallyBy(by);
  if (counted && (since === null || to < since)) return <p className="text-soft">{t("usage.none")}</p>;
  // Use the largest value in each token column to choose the unit for its heading and every row.
  const tokenColumns = counted ? [] : (["tokens", "output", "input", "cache"] as const).map(key => {
    const read = key === "tokens" ? tokens : VALUES[key].read;
    return { key, read, step: tokenColumn(rows.map(row => read(row.counts))) };
  });
  const metrics = counted ? by === "skill" ? ["calls"] as const : ["calls", "launches"] as const
    : ["launches", "runMs", "newConversations"] as const;
  const columns = [...tokenColumns.map(({ key, step }) => headWithUnit(t(`usage.${key}`), step.unit)),
    ...metrics.map(key => {
      const label = by === "skill" || counted && key === "launches" ? "usedLaunches" : key;
      return head(t(`usage.${label}`), key === "calls" ? "times" : VALUES[key].kind);
    }), head(t("usage.tasks"), "tasks")];
  const table = rows.map(row => {
    const show = (value: ListValue) => () => open({ set: "used", value, group: by as UsageGroup, member: row.key });
    const cells = [...tokenColumns.map(({ key, read, step }) => {
      const value = read(row.counts);
      return { text: step.write(value), open: value ? show(key) : undefined };
    }), ...metrics.map(key => key === "calls" ? cell("times", row.calls ?? 0, show(key))
      : cell(VALUES[key].kind, VALUES[key].read(row.counts), show(key))), cell("tasks", row.counts.tasks, show("launches"))];
    return { key: row.key, name: rowName(row, t("tasks.noAgent"), by === "agent"), bar: counted ? row.calls ?? 0 : tokens(row.counts), cells };
  });
  return <BreakdownTable tone="working" id={`usage-${group}`} head={t(`usage.heads.${group}`)} columns={columns} rows={table} />;
}
