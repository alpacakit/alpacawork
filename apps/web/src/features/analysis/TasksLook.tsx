import { memo, useCallback, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { daysBetween, decimalText, delta, format, inUnit, share, shareDelta, shareOf, previousName, unitOf, type Kind } from "./format";
import { Grass } from "./charts";
import { BreakdownSection, BreakdownTable, cell, head } from "./BreakdownTable";
import { BarChart, binsKey, ChartChanges, ChartGroup, DayAxis, inSpanOf, Lead, Leads, lineTop, Parts, Row, spanMost, useLineLabel, useScale, type DayList, type RowSay } from "./rows";
import { ChartHead, Compare, gapTone, Num, OPEN, OpenMark, Rule, RuleCard, Rules, rowName, Value, tip, useChoices } from "./parts";
import { analysisJudgmentValues, analysisWaitKinds, analysisWaitAges, analysisRecordStart, analysisTimeMs, analysisUserWaitMs, perAcceptedTask, type AnalysisJudgmentCounts, type AnalysisWaitingCounts } from "@alpacawork/contract/analysis";
import type { ListSet, ListValue, TasksView } from "./contract";
import type { ListPlace, Span } from "./place";
import { useTasksBreakdown, useChanges, useNear } from "./data";
import { Causes } from "./Causes";
import { Waits } from "./Waits";
import type { Changes } from "./rows";
import type { ChangesView } from "./contract";
import { useViewStore } from "@/state/view-store";

function TasksChanges({ span, head, current, children }: { span: Span; head: TasksView["head"]; current: boolean; children: ReactNode }) {
  const project = useViewStore(state => state.project);
  const changes = useChangeMarks(useChanges(project, span), head, current);
  return <ChartChanges value={changes}>{children}</ChartChanges>;
}

type Days = { from: string; to: string };
export type Open = (list: Omit<ListPlace, "group" | "member"> & Partial<Pick<ListPlace, "group" | "member">>) => void;
const HOUR = 3_600_000;
const judgmentColors = { answers: "bg-answered", accepts: "bg-done", sendBacks: "bg-reworked", stops: "bg-stopped-part" } as const;
const waitColors = { review: "bg-turn", answer: "bg-answered" } as const;
const ageColors = { under1Day: "bg-wait-age-1", from1To3Days: "bg-wait-age-2", from3To7Days: "bg-wait-age-3", atLeast7Days: "bg-wait-age-4" } as const;
const sumWaiting = ({ review, answer }: AnalysisWaitingCounts) => review + answer;
const sumJudgments = (counts: AnalysisJudgmentCounts) => analysisJudgmentValues.reduce((sum, kind) => sum + counts[kind], 0);

/**
 * The tasks that finished in the span. Four numbers lead (through without fixes, finished, the median time until
 * accepted, related PRs), each against the span before and the whole record. Then every counted value as a row on the
 * same days: finished tasks (with the calendar), the share without fixes, and what it took until acceptance. Then the
 * same numbers broken down. Every number opens the tasks behind it.
 */
export const TasksLook = memo(function TasksLook({ view, current, span, root, days, open, zone }: { view: TasksView;
  /** Whether `view` is the answer for what is chosen now (not the last choice's, standing in until it comes). */
  current: boolean; span: Span; root: HTMLElement | null; days: Days; open: Open; zone: string }) {
  const { t } = useTranslation("analysis");
  const bucket = useChoices(state => state.bucket);
  const length = daysBetween(days.from, days.to);
  const now = view.counts.value, before = view.counts.previous;
  const accepted = view.accepted.value, acceptedBefore = view.accepted.previous;
  const judgments = view.judgments.value, judgmentTotal = sumJudgments(judgments);
  const waiting = view.waitingForUser.value, ages = view.waitAges.value, waitingTotal = sumWaiting(waiting);
  const waitingBefore = view.waitingForUser.previous === null ? null : sumWaiting(view.waitingForUser.previous);
  const longWaitShare = waitingTotal ? ages.atLeast7Days / waitingTotal : null;
  const longWaitBefore = waitingBefore ? view.waitAges.previous!.atLeast7Days / waitingBefore : null;
  const whole = analysisRecordStart(view.head) === days.from && view.head.today === days.to;
  const ever = whole ? null : view.ever;
  const time = accepted.time, you = analysisUserWaitMs(time), total = analysisTimeMs(time);

  const countGap = before ? delta("tasks", now.passed, before.passed) : null;
  const shareGap = before ? shareDelta(now.share, before.share) : null;
  const leads = <Leads>
    <Lead name={t("tasks.passed")}
      value={<Value big kind="tasks" value={now.passed} onOpen={() => open({ set: "passed", value: "lead" })} />}
      // Under the number where the column is narrow; there the strip gives way (to 24px) before the share leaves the column.
      beside={now.accepted > 0 && <span className="inline-flex max-w-full min-w-0 items-center gap-2.5" {...tip(now.share === null ? t("chart.shareTipFew", now) : t("chart.shareTip", now))}>
        <span className="flex h-1.5 w-24 min-w-6 shrink gap-0.5 narrow:hidden">
          <i style={{ flex: now.passed }} className="block min-w-0.5 rounded-xs bg-done" />
          <i style={{ flex: now.reworked }} className="block min-w-0.5 rounded-xs bg-reworked" />
        </span>
        <button type="button" onClick={() => open({ set: "accepted", value: null })} className={OPEN}>
          <b className="text-heading font-semibold tabular-nums">{share(now.share)}</b><OpenMark type="text-heading" /></button>
      </span>}
      compare={before && <div className="flex flex-wrap gap-x-2.5 text-xs text-soft">
        <span className="whitespace-nowrap">{previousName(length)} {format("tasks", before.passed)}{before.share !== null && `${t("sep")}${share(before.share)}`}</span>
        <b className="font-normal whitespace-nowrap text-muted">{countGap}
          {shareGap !== null && <>{t("sep")}<span className={gapTone(now.share!, before.share!, "up")}>{shareGap}</span></>}</b>
      </div>}
      ever={ever && `${format("tasks", ever.counts.passed)}${ever.counts.share !== null ? `${t("sep")}${share(ever.counts.share)}` : ""}`} />
    <Lead name={t("tasks.finished")} value={<Value big kind="tasks" value={now.finished} onOpen={() => open({ set: "finished", value: null })} />}
      compare={<Compare kind="tasks" value={now.finished} previous={before?.finished ?? null} length={length} />}
      ever={ever && format("tasks", ever.counts.finished)} />
    <Lead name={t("until.lead")} value={<Value big kind="hours" value={accepted.leadMedianMs} onOpen={() => open({ set: "accepted", value: "lead" })} />}
      compare={accepted.leadMedianMs === null ? null : <Compare kind="hours" value={accepted.leadMedianMs} previous={acceptedBefore?.leadMedianMs ?? null} length={length} />}
      ever={ever && ever.accepted.leadMedianMs !== null ? format("hours", ever.accepted.leadMedianMs) : null} />
    <Lead name={t("until.deliverablePrs")} value={<Value big kind="prs" value={accepted.deliverablePrs} onOpen={() => open({ set: "accepted", value: "deliverablePrs" })} />}
      compare={<Compare kind="prs" value={accepted.deliverablePrs} previous={acceptedBefore?.deliverablePrs ?? null} length={length} />}
      ever={ever && format("prs", ever.accepted.deliverablePrs)} />
  </Leads>;

  const points = view.series?.points ?? [], today = view.head.today;
  const at = (i: number) => points[i]!;
  const spent = (i: number) => { const time = at(i).accepted.time; return [analysisUserWaitMs(time), time.ai, time.other] as const; };
  const total_ = (i: number) => analysisTimeMs(at(i).accepted.time);
  const steady = (i: number) => at(i).counts.share !== null;
  const finishedParts = useFinishedParts();
  // The per-task lines: the share without fixes (of the tasks accepted), the median time, and checks and questions per task.
  const lines = useMemo(() => {
    const per = (amount: (i: number) => number) => points.map((p, i) => perAcceptedTask(amount(i), p.counts.accepted));
    return {
      share: points.map(({ counts }) => counts.share ?? perAcceptedTask(counts.passed, counts.accepted)), median: points.map(p => p.accepted.leadMedianMs),
      submits: per(i => points[i]!.accepted.submits), questions: per(i => points[i]!.accepted.questions),
    };
  }, [points]);
  // Both scales are the chosen span's: a larger bin or point outside it is cut at the top, and marked so.
  const inSpan = inSpanOf(points, days), most = (amount: (i: number) => number) => spanMost(points, days, amount);
  const tops = { median: lineTop(lines.median, steady, inSpan), submits: lineTop(lines.submits, steady, inSpan), questions: lineTop(lines.questions, steady, inSpan) };
  const scales = {
    finished: useScale(most(i => at(i).counts.finished), 1, unitOf("tasks"), true),
    judgments: useScale(most(i => sumJudgments(at(i).judgments)), 1, unitOf("times"), true),
    waiting: useScale(most(i => sumWaiting(at(i).waitingForUser)), 1, unitOf("tasks"), true),
    total: useScale(most(total_), HOUR, t("unit.hours"), false),
    submits: useScale(most(i => at(i).accepted.submits), 1, unitOf("times"), true),
    questions: useScale(most(i => at(i).accepted.questions), 1, unitOf("questions"), true),
    prs: useScale(most(i => at(i).accepted.deliverablePrs), 1, unitOf("prs"), true),
  };
  const faint = (i: number) => !steady(i), lineLabel = useLineLabel();
  const overlays = {
    share: { values: lines.share, top: 1, label: "100%", faint },
    median: { values: lines.median, top: tops.median, label: lineLabel("hours", tops.median), faint },
    submits: { values: lines.submits, top: tops.submits, label: lineLabel("times", tops.submits), faint },
    questions: { values: lines.questions, top: tops.questions, label: lineLabel("questions", tops.questions), faint },
  };
  const say: RowSay[] = useMemo(() => {
    const acceptedBase = (i: number) => t("window.accepted", { count: at(i).counts.accepted });
    const ratio = (value: number | null, kind: Kind) => value === null ? "—" : kind === "plain" ? share(value) : format(kind, value);
    const perText = (value: number | null, kind: "times" | "questions") => value === null ? "—" : inUnit(decimalText(value, 2), unitOf(kind));
    const onBin = (set: Parameters<Open>[0]["set"], value: Parameters<Open>[0]["value"]) => (bin: { from: string; to: string }) => ({ set, value, from: bin.from, to: bin.to });
    return [
      { name: t("tasks.finished"), total: i => format("tasks", at(i).counts.finished), list: onBin("finished", null),
        parts: i => finishedParts(at(i).counts),
        // On fewer than ten accepted the share is not given (its point is hollow): the window says the counts instead.
        line: { name: t("chart.share"), value: i => { const c = at(i).counts;
          return c.share !== null ? share(c.share) : c.accepted ? t("window.passedOf", { count: c.accepted, passed: c.passed }) : "—"; },
          base: i => { const c = at(i).counts;
            return c.share === null && c.accepted ? t("tasks.few") : t("chart.shareTip", { accepted: c.accepted, passed: c.passed }); } } },
      { name: t("judgments.title"), total: i => format("times", sumJudgments(at(i).judgments)),
        list: (bin, i) => sumJudgments(at(i).judgments) ? onBin("judged", null)(bin) : null,
        parts: i => analysisJudgmentValues.map(kind => {
          const value = at(i).judgments[kind];
          return { color: judgmentColors[kind], name: t(`judgments.${kind}`), value: format("times", value),
            list: value ? onBin("judged", kind) : undefined };
        }) },
      { name: t("waitingForUser.title"), total: i => format("tasks", sumWaiting(at(i).waitingForUser)),
        list: (bin, i) => sumWaiting(at(i).waitingForUser) ? onBin("waitingForUser", null)(bin) : null,
        parts: i => analysisWaitKinds.map(kind => {
          const count = at(i).waitingForUser[kind];
          return { color: waitColors[kind], name: t(`time.${kind}`), value: format("tasks", count),
            list: count ? onBin("waitingForUser", kind) : undefined };
        }) },
      { name: t("waitAges.title"), total: i => format("tasks", sumWaiting(at(i).waitingForUser)),
        list: (bin, i) => sumWaiting(at(i).waitingForUser) ? onBin("waitingForUser", null)(bin) : null,
        parts: i => analysisWaitAges.map(age => {
          const count = at(i).waitAges[age];
          return { color: ageColors[age], name: t(`waitAges.${age}`), value: format("tasks", count),
            share: shareOf(count, sumWaiting(at(i).waitingForUser)), list: count ? onBin("waitingForUser", age) : undefined };
        }) },
      { name: t("time.total"), total: i => format("hours", total_(i)), list: onBin("accepted", "lead"),
        parts: i => { const [y, a, o] = spent(i), all = total_(i);
          const day = (value: "you" | "ai" | "other", amount: number) => amount ? onBin("accepted", value) : undefined;
          return [{ color: "bg-turn", name: t("time.you"), value: format("hours", y), share: shareOf(y, all), list: day("you", y) },
            { color: "bg-working", name: t("time.ai"), value: format("hours", a), share: shareOf(a, all), list: day("ai", a) },
            { color: "bg-rest", name: t("time.other"), value: format("hours", o), share: shareOf(o, all), list: day("other", o) }]; },
        line: { name: t("line.median"), value: i => ratio(lines.median[i]!, "hours"), base: acceptedBase } },
      { name: t("until.submits"), total: i => format("times", at(i).accepted.submits), list: onBin("accepted", "submits"),
        line: { name: t("line.perTask"), value: i => perText(lines.submits[i]!, "times"), base: acceptedBase } },
      { name: t("until.questions"), total: i => format("questions", at(i).accepted.questions), list: onBin("accepted", "questions"),
        line: { name: t("line.perTask"), value: i => perText(lines.questions[i]!, "questions"), base: acceptedBase } },
      { name: t("until.deliverablePrs"), total: i => format("prs", at(i).accepted.deliverablePrs), list: onBin("accepted", "deliverablePrs") },
    ];
  }, [points, lines, finishedParts, t]);
  // A part of a row's whole on the left: its number, and (when there are any) its tasks, opened from anywhere on its line.
  const part = (kind: Kind, value: number, list: Parameters<Open>[0]) => ({ value: <Value small kind={kind} value={value} />, onOpen: value ? () => open(list) : undefined });
  // The per-task numbers of the span on the left, against the span before.
  const submitsPer = perAcceptedTask(accepted.submits, now.accepted), submitsPerBefore = acceptedBefore && before ? perAcceptedTask(acceptedBefore.submits, before.accepted) : null;
  const questionsPer = perAcceptedTask(accepted.questions, now.accepted), questionsPerBefore = acceptedBefore && before ? perAcceptedTask(acceptedBefore.questions, before.accepted) : null;
  const gap = (value: number | null, previous: number | null, kind: "pt" | "hours" | "per", better?: "up" | "down") => {
    if (value === null || previous === null) return null;
    const text = kind === "pt" ? shareDelta(value, previous) : kind === "hours" ? delta("hours", value, previous) : perGap(value, previous);
    return <span className={gapTone(value, previous, better)}>{text}</span>;
  };
  const perGap = (value: number, previous: number) => { const g = Math.round((value - previous) * 100) / 100;
    return g === 0 ? t("same") : `${g > 0 ? "+" : "−"}${decimalText(Math.abs(g), 2)}`; };
  const openDay = useCallback((list: DayList) => open({ set: list.set, value: list.value, group: list.group ?? null, member: list.member ?? null, days: { from: list.from, to: list.to } }), [open]);
  const rows = <TasksChanges span={span} head={view.head} current={current}><ChartGroup bins={points} span={days} today={today} bucket={bucket} rows={say} open={openDay}>
    <div key={binsKey(points)}>
      {/* A row whose number is a lead's above says no span before again (the lead says it). */}
      <Row row={0} className="border-t-0" left={<>
        <Num className="" label={t("tasks.finished")} kind="tasks" value={now.finished} previous={null} length={length}
          onOpen={() => open({ set: "finished", value: null })} />
        <Parts items={[
          { color: "bg-done", name: t("outcome.passed"), ...part("tasks", now.passed, { set: "passed", value: "lead" }) },
          { color: "bg-reworked", name: t("outcome.reworked"), ...part("tasks", now.reworked, { set: "reworked", value: "lead" }) },
          { color: "bg-stopped-part", name: t("outcome.stopped"), ...part("tasks", now.stopped, { set: "stopped", value: null }) }]}
          line={{ name: t("chart.share"), value: <ShareValue value={now.share} onOpen={now.accepted ? () => open({ set: "accepted", value: null }) : undefined} />,
            gap: before && gap(now.share, before.share, "pt", "up") }} />
        {view.grass && <div className="mt-6 narrow:mt-4"><Grass from={view.grass.from} counts={view.grass.finished} firstDay={analysisRecordStart(view.head)} today={today} span={days} /></div>}
      </>}>
        <BarChart row={0} height="h-76 narrow:h-32" scale={scales.finished} grow overlay={overlays.share}
          values={i => [["bg-done", at(i).counts.passed, 0], ["bg-reworked", at(i).counts.reworked, 1], ["bg-stopped-part", at(i).counts.stopped, 2]]} />
        <DayAxis />
      </Row>
      <Row row={1} left={<>
        <Num className="" label={t("judgments.title")} kind="times" value={judgmentTotal}
          previous={view.judgments.previous ? sumJudgments(view.judgments.previous) : null}
          length={length} onOpen={() => open({ set: "judged", value: null })} />
        <Parts items={analysisJudgmentValues.map(kind => ({ color: judgmentColors[kind], name: t(`judgments.${kind}`),
          ...part("times", judgments[kind], { set: "judged", value: kind }) }))} />
      </>}>
        <BarChart row={1} height="h-30 narrow:h-22" scale={scales.judgments}
          values={i => analysisJudgmentValues.map((kind, index) => [judgmentColors[kind], at(i).judgments[kind], index])} />
      </Row>
      <Row row={2} left={<>
        <Num className="" label={t("waitingForUser.title")} kind="tasks" value={waitingTotal}
          previous={waitingBefore} length={length} onOpen={() => open({ set: "waitingForUser", value: null })} />
        <Parts items={analysisWaitKinds.map(kind => ({ color: waitColors[kind], name: t(`time.${kind}`),
          ...part("tasks", waiting[kind], { set: "waitingForUser", value: kind }) }))} />
      </>}>
        <BarChart row={2} height="h-30 narrow:h-22" scale={scales.waiting}
          values={i => analysisWaitKinds.map((kind, index) => [waitColors[kind], at(i).waitingForUser[kind], index])} />
      </Row>
      <Row row={3} left={<>
        <Num className="" label={t("waitAges.title")} kind="percent" value={longWaitShare}
          previous={longWaitBefore} length={length} onOpen={() => open({ set: "waitingForUser", value: "atLeast7Days" })}
          beside={<span className="ms-2 text-xs text-muted">{t("waitAges.atLeast7Days")}</span>} />
        <Parts items={analysisWaitAges.map(age => ({ color: ageColors[age], name: t(`waitAges.${age}`),
          ...part("tasks", ages[age], { set: "waitingForUser", value: age }), share: shareOf(ages[age], waitingTotal) }))} />
      </>}>
        <BarChart row={3} height="h-30 narrow:h-22" scale={{ top: 1, label: "100%" }} proportional
          values={i => analysisWaitAges.map((age, index) => [ageColors[age], at(i).waitAges[age], index])} />
      </Row>
      <Row row={4} left={<>
        <Num className="" label={t("time.total")} kind="hours" value={total} previous={acceptedBefore ? analysisTimeMs(acceptedBefore.time) : null}
          length={length} onOpen={() => open({ set: "accepted", value: "lead" })} />
        <Parts items={[
          { color: "bg-turn", name: t("time.you"), ...part("hours", you, { set: "accepted", value: "you" }), share: shareOf(you, total) },
          { color: "bg-working", name: t("time.ai"), ...part("hours", time.ai, { set: "accepted", value: "ai" }), share: shareOf(time.ai, total) },
          { color: "bg-rest", name: t("time.other"), ...part("hours", time.other, { set: "accepted", value: "other" }), share: shareOf(time.other, total) }]}
          line={{ name: t("line.median"), value: <Value small kind="hours" value={accepted.leadMedianMs} onOpen={() => open({ set: "accepted", value: "lead" })} />,
            gap: gap(accepted.leadMedianMs, acceptedBefore?.leadMedianMs ?? null, "hours") }} />
        {/* Your turn, by where you were while it waited. */}
        {you > 0 && <><p className="mt-3 text-xs text-soft">{t("waits.title")}</p><Waits waits={accepted.waits} total={you} className="mt-1" /></>}
      </>}>
        <BarChart row={4} height="h-30 narrow:h-22" scale={scales.total} overlay={overlays.median}
          values={i => { const [y, a, o] = spent(i); return [["bg-turn", y, 0], ["bg-working", a, 1], ["bg-rest", o, 2]]; }} />
      </Row>
      <Row row={5} left={<>
        <Num className="" label={t("until.submits")} kind="times" value={accepted.submits} previous={acceptedBefore?.submits ?? null} length={length}
          onOpen={() => open({ set: "accepted", value: "submits" })} />
        <Parts line={{ name: t("line.perTask"), value: <PerValue value={submitsPer} unit={unitOf("times")} onOpen={() => open({ set: "accepted", value: "submits" })} />,
          gap: gap(submitsPer, submitsPerBefore, "per", "down") }} />
      </>}>
        <BarChart row={5} height="h-16 narrow:h-13" scale={scales.submits} tone="turn" overlay={overlays.submits} values={i => [["", at(i).accepted.submits]]} />
      </Row>
      <Row row={6} left={<>
        <Num className="" label={t("until.questions")} kind="questions" value={accepted.questions} previous={acceptedBefore?.questions ?? null} length={length}
          onOpen={() => open({ set: "accepted", value: "questions" })} />
        <Parts line={{ name: t("line.perTask"), value: <PerValue value={questionsPer} unit={unitOf("questions")} onOpen={() => open({ set: "accepted", value: "questions" })} />,
          gap: gap(questionsPer, questionsPerBefore, "per") }} />
      </>}>
        <BarChart row={6} height="h-16 narrow:h-13" scale={scales.questions} tone="turn" overlay={overlays.questions} values={i => [["", at(i).accepted.questions]]} />
      </Row>
      <Row row={7} left={<Num className="" label={t("until.deliverablePrs")} kind="prs" value={accepted.deliverablePrs} previous={null} length={length}
        onOpen={() => open({ set: "accepted", value: "deliverablePrs" })} />}>
        <BarChart row={7} height="h-16 narrow:h-13" scale={scales.prs} tone="muted" values={i => [["", at(i).accepted.deliverablePrs]]} />
        <DayAxis />
      </Row>
    </div>
  </ChartGroup></TasksChanges>;

  return <>
    {leads}
    <ChartHead />
    {rows}
    <Causes accepted={accepted} open={open} />
    <TasksBreakdown span={span} root={root} open={open} />
    {/* Every name the look shows, in cards in the order the rows show them. */}
    <Rules>
      <RuleCard><Rule name={t("tasks.passed")}>{t("def.lead")}<ul><li>{t("def.one")}</li><li>{t("def.two")}</li><li>{t("def.three")}</li></ul>
        <p>{t("def.after")}</p></Rule></RuleCard>
      <RuleCard><Rule name={t("tasks.finished")}>{t("def.finishedTasksText")}</Rule>
        <Rule name={t("tasks.accepted")}>{t("def.acceptedText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("judgments.title")}>{t("def.judgmentsText")}<p>{t("def.judgmentReviewText")}</p></Rule>
        {analysisJudgmentValues.map(kind => <Rule key={kind} name={t(`judgments.${kind}`)}>{t(`def.${kind}Text`)}</Rule>)}</RuleCard>
      <RuleCard><Rule name={t("waitingForUser.title")}>{t("def.waitingForUserText")}</Rule>
        <Rule name={t("waitAges.title")}>{t("def.waitAgesText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("def.leadName")}>{t("def.leadText")}</Rule>
        <Rule name={t("time.you")}>{t("def.youText")}</Rule>
        <Rule name={t("time.ai")}>{t("def.aiText")}</Rule>
        <Rule name={t("time.other")}>{t("def.otherText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("until.submits")}>{t("def.submitsText")}</Rule>
        <Rule name={t("until.questions")}>{t("def.questionsText")}</Rule>
        <Rule name={t("def.perTaskName")}>{t("def.perTaskText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("def.prName")}>{t("def.prText")}</Rule>
        <Rule name={t("def.modelName")}>{t("def.modelText")}</Rule></RuleCard>
      <RuleCard><Rule name={t("def.everName")}>{t("def.everText")}</Rule>
        <Rule name={t("def.dayName")}>{zone}</Rule></RuleCard>
    </Rules>
  </>;
});

/**
 * The tasks broken down (by model, AI or project): read on its own when it comes near the screen, after the numbers
 * above it, so choosing another breakdown waits for this table alone.
 */
function TasksBreakdown({ span, root, open }: { span: Span; root: HTMLElement | null; open: Open }) {
  const { t } = useTranslation("analysis");
  const { bucket, taskGroup } = useChoices();
  const project = useViewStore(state => state.project);
  const [near, wanted] = useNear(root);
  const read = useTasksBreakdown(project, span, bucket, taskGroup, wanted);
  return <BreakdownSection near={near} group={taskGroup} read={read}
    items={[["model", t("tasks.by.model")], ["agent", t("tasks.by.agent")], ["project", t("tasks.by.project")]]}
    choose={taskGroup => useChoices.getState().choose({ taskGroup, all: false })}>
    {({ breakdown }) =>
      <BreakdownTable tone="done" id={`tasks-${taskGroup}`} head={t(`tasks.by.${taskGroup}`)}
        columns={[head(t("tasks.cols.finished"), "tasks"), head(t("tasks.cols.accepted"), "tasks"), head(t("tasks.cols.passed"), "tasks"), t("chart.share"),
          head(t("tasks.cols.lead"), "hours"), t("tasks.cols.submits")]}
        rows={breakdown.rows.map(row => {
          const show = (set: ListSet, value: ListValue | null) => () => open({ set, value, group: breakdown.by, member: row.key });
          return { key: row.key, name: rowName(row, t("tasks.noAgent"), taskGroup === "agent"), bar: row.finished, cells: [
            cell("tasks", row.finished, show("finished", null)),
            cell("tasks", row.accepted, show("accepted", null)),
            cell("tasks", row.passed, show("passed", "lead")),
            { text: share(row.share), tip: row.accepted && row.share === null ? t("tasks.few") : undefined,
              split: row.share !== null ? [row.passed, row.accepted - row.passed] : undefined,
              open: row.accepted ? show("accepted", null) : undefined },
            row.leadMedianMs === null ? { text: "—" } : cell("hours", row.leadMedianMs, show("accepted", "lead")),
            row.submitsPerAccepted === null ? { text: "—" } : { text: decimalText(row.submitsPerAccepted, 2), open: show("accepted", "submits") },
          ] };
        })} />}
  </BreakdownSection>;
}

/**
 * The changes to draw on the charts (`analysis changes`): only an answer for the project and days the charts show
 * (`head`), whichever of the two answers comes first after another span is chosen; until then "reading". The read is
 * for what is chosen now, so it is said to have failed only on charts drawn for that too (`current`), not on the last
 * choice's standing in until theirs comes.
 */
export function changesFor(read: { data?: ChangesView; isError: boolean }, head: TasksView["head"], current: boolean): ChangesView["changes"] | "reading" | "failed" {
  const view = read.data;
  if (view && view.head.project === head.project && view.head.period.from === head.period.from && view.head.period.to === head.period.to)
    return view.changes;
  return read.isError && current ? "failed" : "reading";
}
const dayFormatters = new Map<string, Intl.DateTimeFormat>();
function dayFormatter(timeZone: string) {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}
/** The changes, by their local days and in words, as the charts' marks. */
function useChangeMarks(read: { data?: ChangesView; isError: boolean }, head: TasksView["head"], current: boolean): Changes {
  const { t } = useTranslation("analysis");
  const changes = changesFor(read, head, current);
  return useMemo(() => {
    if (!Array.isArray(changes)) return changes;
    const day = dayFormatter(head.timeZone);
    return changes.map(change => ({ day: day.format(new Date(change.at)), words: change.changes.map(each => changeWords(each, t)) }));
  }, [changes, head.timeZone, t]);
}
/**
 * One change in words: a skill or an instruction file by its name (its versions are digests, which say nothing), the
 * others from what to what.
 */
function changeWords(change: ChangesView["changes"][number]["changes"][number], t: (key: string, options?: Record<string, unknown>) => string) {
  const what = t(`change.${change.what}`);
  if (change.what === "skill" || change.what === "instruction-file")
    return t(change.from === null ? "change.added" : change.to === null ? "change.removed" : "change.updated", { what, name: change.name ?? "" });
  return t("change.fromTo", { what, from: change.from ?? "—", to: change.to ?? "—" });
}

/** The parts of a day's finished tasks, as its window says them under the total, in the colours they are drawn in. */
export function useFinishedParts() {
  const { t } = useTranslation("analysis");
  // Each part opens its own tasks of the bin's days, as the same part on the left opens the span's.
  return useCallback((counts: { passed: number; reworked: number; stopped: number }) => {
    const day = (set: ListSet, value: ListValue | null) => (bin: { from: string; to: string }) => ({ set, value, from: bin.from, to: bin.to });
    return [
      { color: "bg-done", name: t("outcome.passed"), value: format("tasks", counts.passed), list: counts.passed ? day("passed", "lead") : undefined },
      { color: "bg-reworked", name: t("outcome.reworked"), value: format("tasks", counts.reworked), list: counts.reworked ? day("reworked", "lead") : undefined },
      { color: "bg-stopped-part", name: t("outcome.stopped"), value: format("tasks", counts.stopped), list: counts.stopped ? day("stopped", null) : undefined }];
  }, [t]);
}

/** The share without fixes, large enough to read beside its name, opening the accepted tasks. */
function ShareValue({ value, onOpen }: { value: number | null; onOpen?: () => void }) {
  if (!onOpen || value === null) return <span className="inline-flex items-baseline gap-0.5"><b className="font-semibold tabular-nums">{share(value)}</b><i aria-hidden className="inline-block size-3 flex-none" /></span>;
  return <button type="button" onClick={onOpen} className={OPEN}><b className="font-semibold tabular-nums">{share(value)}</b><OpenMark /></button>;
}
/** An amount per task (two places), with its unit, opening its tasks. */
function PerValue({ value, unit, onOpen }: { value: number | null; unit: string; onOpen: () => void }) {
  if (value === null) return <span className="inline-flex items-baseline gap-0.5"><b className="font-semibold">—</b><i aria-hidden className="inline-block size-3 flex-none" /></span>;
  return <button type="button" onClick={onOpen} className={OPEN}>
    <b className="font-semibold tabular-nums">{decimalText(value, 2)}</b>{unit && <span className="text-xs text-muted">{unit}</span>}<OpenMark /></button>;
}
