import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { compareHistoryEvents, toldByWork } from "@alpacawork/contract";
import type { HistoryCrewDTO, LivePlacementDTO, LiveRunDTO, TaskHistoryDTO } from "@alpacawork/contract/control";
import type { HistoryWindow } from "@/data/history-window";
import { useTaskNames } from "@/data/queries";
import type { TaskDetail } from "@/data/types";
import { agentModelName, peopleAgentNames, visibleAgentNames, type ModelName } from "@/domain/agent-label";
import { endAgents } from "@/domain/end-agent";
import { eventKey, logKey, type HistoryEvent } from "@/domain/history";
import { historyRows, rowTargets, sameValue, type HistoryRow } from "@/domain/history-rows";
import { feedTurns, type FeedTurn, type Told } from "@/domain/history-turns";
import { isCurrentWait } from "@/domain/pending-report";
import type { PeopleIndex } from "@/domain/people";
import { questionReports } from "@/domain/question-reports";
import { reportEvent, turnRecord } from "@/domain/report-events";
import { reviewReports } from "@/domain/review-reports";
import { finishedBy } from "@/domain/tasks";
import type { MarkdownTask } from "./MarkdownBody";
import { orderRecordWords } from "./StartOrder";
import { collectTurnHeads } from "./turns/turn-checks";

/** What a History row draws of its Task. */
export type RowTask = MarkdownTask & Pick<TaskDetail, "questions">;

/** The records held of a Task's History as rows, by turn: History draws every page it holds, the work's tab one turn. */
export function useHistoryRows(task: TaskDetail, people: PeopleIndex, pages: readonly HistoryWindow[] | undefined) {
  const { t } = useTranslation("reader");
  // The server's History, one row per record and newest first (the task's own and what it sees of its children): this
  // only says how each looks. A page read again after a write brings a record once more; it is drawn once.
  const named = useMemo(() => {
    const named = new Map<string, NonNullable<TaskHistoryDTO["tasks"]>[string]>();
    pages?.forEach(page => {
      for (const [id, task] of Object.entries(page.tasks ?? {})) named.set(id, task);
    });
    return named;
  }, [pages]);
  const events = useMemo(() => {
    const events = new Map<string, HistoryEvent>();
    pages?.forEach(page => page.events.forEach(event => events.set(eventKey(event), event)));
    return events;
  }, [pages]);
  // The list is read for the Tasks this History names alone (their titles and parents): a change to any other row, or
  // a Run's activity, rebuilds no row here.
  const namedIds = useMemo(() => {
    const ids = new Set<string>([task.id, ...(task.parent ? [task.parent] : [])]);
    for (const event of events.values()) {
      ids.add(event.taskId);
      if (event.author?.kind === "parent") ids.add(event.author.taskId);
      if (event.kind === "question" && event.askedTo && event.askedTo !== "user") ids.add(event.askedTo);
      if (event.dependencies) for (const id of [...event.dependencies.after, ...event.dependencies.previous]) ids.add(id);
    }
    for (const [id, each] of named) { ids.add(id); if (each.parentId) ids.add(each.parentId); }
    return [...ids].sort();
  }, [events, named, task.id, task.parent]);
  const everyName = useTaskNames(namedIds, false), shownName = useTaskNames(namedIds, true);
  // A failed Run still waiting for a decision can be closed from its row: only which of this History's Runs those are.
  const reviewRuns = useMemo(() => [...events.values()].filter(event => event.kind === "error"
    && people.runs.get(event.id)?.state === "needs_review").map(event => event.id).join(" "), [events, people.runs]);
  // Who stood at each end, as the rows say it: only placements and Runs of the Tasks this History names.
  const crewPeople = useAgentFacts(people, namedIds);
  const { id, state, ball, rowFacts, userQuestions, userReviews } = task;
  const { position, kind } = rowFacts;
  const turn = turnRecord(task), finished = finishedBy(task)?.id;
  const reports = useMemo(() => {
    const waiting = new Set(reviewRuns.split(" "));
    const recordTask = { id, state, ball, rowFacts: { position, kind }, userQuestions, userReviews };
    const finish = finished && logKey(id, finished);
    const ordered = [...events.values()].sort(compareHistoryEvents);
    const ranks = new Map<string, number>();
    for (let at = 0; at < ordered.length; at++) ranks.set(eventKey(ordered[at]!), at);
    return reviewReports(questionReports(ordered.filter(event => !toldByWork(event)).map(event => {
      const said = reportEvent(event, taskId => taskId === id ? turn : null);
      const words = event.dependencies ? orderRecordWords(event.dependencies, id => everyName.get(id)?.title
        ?? named.get(id)?.title, t) : null;
      // The server's own continuation past a usage limit is said by that fact, in the reader's language, not by its body.
      const auto = event.autoResumed ? { text: t("ui:resume.autoResumed"), description: t("ui:resume.autoResumed") } : null;
      const report = words ? { ...said, ...words } : auto ? { ...said, ...auto } : said;
      // A failed Run that still waits for a decision on it can be closed from its row.
      return report.key === finish ? { ...report, finish: true }
        : report.kind === "error" && waiting.has(event.id) ? { ...report, runId: event.id } : report;
    }), recordTask), recordTask).map(report => isCurrentWait(recordTask, report) ? { ...report, currentWait: true } : report).sort((a, b) => b.at.localeCompare(a.at) || (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity) || b.key.localeCompare(a.key));
  }, [events, id, state, ball, position, kind, userQuestions, userReviews, turn, finished, reviewRuns, everyName, named, t]);
  // Who each Task a row names is: the page says, finished Tasks too, and the live index is there for a page that does not.
  // Who stood at each end, when its record does not say: the placements and their Runs, the live ones and those each
  // page brings of the Tasks it names (end-agent).
  const agentAt = useMemo(() => {
    const crews: (readonly [string, HistoryCrewDTO])[] = [];
    for (const page of pages ?? []) {
      for (const [id, each] of Object.entries(page.tasks ?? {})) if (each.crew) crews.push([id, each.crew]);
    }
    return endAgents(crewPeople, crews);
  }, [pages, crewPeople]);
  const rows = useMemo(() => {
    const taskOf = (id: string) => {
      return named.get(id) ?? shownName.get(id);
    };
    // A Task right below its project has no parent Task: what it reports goes to you.
    return historyRows(reports, { id: task.id, parentId: task.parent }, taskOf, agentAt);
  }, [reports, named, shownName, task.id, task.parent, agentAt]);
  const targets = useMemo(() => rowTargets(rows), [rows]);
  const agentNames = useMemo(() => {
    const known: ModelName[] = [...peopleAgentNames(people)];
    for (const page of pages ?? []) for (const task of Object.values(page.tasks ?? {})) {
      if (!task.crew) continue;
      for (const run of task.crew.runs) known.push(agentModelName(run.modelId, run.effort, run.agent));
      for (const placement of task.crew.placements) known.push(agentModelName(null, null, placement.profileKey));
    }
    const names: string[] = [];
    const addFlow = (end: HistoryRow["flow"]["to"]) => {
      if (end?.profileKey && end.modelId !== undefined) known.push(agentModelName(end.modelId, end.effort, end.profileKey));
    };
    for (const row of rows) {
      if ("own" in row.name) {
        if (row.name.own.agent) names.push(row.name.own.agent);
      } else for (const end of row.name.ends) if (end.agent) names.push(end.agent);
      addFlow(row.flow.from);
      addFlow(row.flow.to);
    }
    return visibleAgentNames(names, known);
  }, [people, rows, pages, t]);
  const heads = useMemo(() => collectTurnHeads(pages), [pages]);
  const told = useMemo((): Told[] => [...events.values()].flatMap(event => toldByWork(event) ? [{ key: eventKey(event), at: event.at, turn: event.turn!.key, ...(event.kind === "request" ? { request: event.id } : { run: event.runId }) }] : []), [events]);
  const drawnTurns = useRef<FeedTurn[]>([]);
  const everyTurn = useMemo(() => feedTurns(rows, heads, told, drawnTurns.current), [rows, heads, told]);
  drawnTurns.current = everyTurn;
  return { rows, reports, targets, agentAt, agentNames, heads, told, turns: everyTurn };
}

/** Keep the same `RowTask` reference while id, title, files and questions remain value-equal across refetches. */
export function useStableRowTask(task: TaskDetail): RowTask {
  const held = useRef<RowTask | null>(null);
  const prev = held.current;
  if (!prev || prev.id !== task.id || prev.title !== task.title
    || !sameValue(prev.files, task.files) || !sameValue(prev.questions, task.questions)) {
    held.current = { id: task.id, title: task.title, files: task.files, questions: task.questions };
  }
  return held.current!;
}

/**
 * The people as History's rows name them (end-agent): only placements and Runs of the Tasks this History names.
 * The same object while those say the same, so unrelated Tasks' Runs or activity updates do not rebuild rows.
 */
function useAgentFacts(people: PeopleIndex, taskIds: readonly string[]): Pick<PeopleIndex, "placements" | "runsByPlacement"> {
  const held = useRef<{ key: string; facts: Pick<PeopleIndex, "placements" | "runsByPlacement"> } | null>(null);
  const scoped = useMemo(() => {
    const wanted = new Set(taskIds);
    const placements = new Map<string, LivePlacementDTO>();
    const runsByPlacement = new Map<string, LiveRunDTO[]>();
    const parts: string[] = [];
    for (const placement of people.placements.values()) {
      if (!wanted.has(placement.taskId)) continue;
      placements.set(placement.id, placement);
      parts.push(`${placement.id} ${placement.taskId} ${placement.profileKey} ${placement.responsible} ${placement.startedAt} ${placement.endedAt}`);
      const runs = people.runsByPlacement.get(placement.id);
      if (!runs?.length) continue;
      runsByPlacement.set(placement.id, runs);
      for (const run of runs)
        parts.push(`${run.id} ${run.placementId} ${run.agent} ${run.modelId ?? ""} ${run.effort ?? ""} ${run.createdAt} ${run.startedAt}`);
    }
    return { key: parts.join("\n"), facts: { placements, runsByPlacement } };
  }, [people.placements, people.runsByPlacement, taskIds]);
  if (held.current?.key !== scoped.key) held.current = scoped;
  return held.current.facts;
}
